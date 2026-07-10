/**
 * Base→Plus upsell (weekly, one email, once ever per user).
 *
 * Runs Tuesdays from the 09:00 UTC dispatcher (queue-consumer.ts). Targets
 * Base-tier subscribers already doing BY HAND what Compound Plus automates —
 * the two Plus-demand signals visible in D1:
 *
 *   • `investments` — manual `account_holdings` rows (compound-ledger;
 *     `source IS NULL OR source != 'plaid'` — 'plaid' rows are the live sync
 *     Plus itself writes). Plus = live Plaid Investments holdings sync.
 *   • `property`    — a manually-valued property account (compound-core;
 *     `accounts.subtype='property' AND home_value_auto_sync = 0`). Plus =
 *     automatic monthly AVM refresh (specs/home-value-integration.md).
 *
 * ONE email ever per user, not per angle: when both signals exist the cron
 * picks the STRONGEST angle present (investments preferred — recurring
 * manual-entry pain beats a drifting once-a-quarter number), and the
 * notification_log dedup matches `plus_upsell:%` regardless of angle.
 *
 * "Base tier" mirrors lib/billing/tier.ts resolution in scan form: an
 * access-granting own sub (`status IN ('active','trialing')`) with
 * `plan_tier='base'`, EXCLUDING household members whose OWNER holds a
 * granting Plus sub (they inherit Plus — "partner included" — so the pitch
 * would be wrong). The founder-admin is excluded because the scan drops
 * `role IN ('coach','admin')` entirely (the consumer-drip rule,
 * activation-drip pattern; `resolvePlanTier` force-returns 'plus' for the
 * founder anyway). Deletion-scheduled and product_updates-unsubscribed users
 * are excluded with the standard gates.
 *
 * Ledger probe cost: one indexed point query per base-tier candidate, via
 * ledgerForUser — never env.DB_LEDGER directly (sharding seam rule,
 * lib/db/ledger.ts).
 *
 * Delivery: `type:"plus_upsell"` through the standard sendQueuedEmail
 * pipeline (USER_DRIP_TYPES — marketing safeguards + the profiles
 * product_updates unsubscribe footer + KV send-idempotency marker
 * `email_sent:plus_upsell:<email>:`). Body in
 * lib/email/templates/plus-upsell.ts (pricing from pricing-constants, never
 * hard-coded).
 *
 * Producer/consumer split (2026-07-10 perf audit): this used to keyset-
 * paginate `pickCandidates` INLINE — the `for (;;)` scan loop pulled
 * successive 200-row pages and ran the per-candidate dedup/angle/send/insert
 * work for EVERY row of EVERY page within the SAME cron invocation, so a
 * base-tier cohort of a few hundred users could exceed the consumer worker's
 * ~1,000-subrequest-per-invocation ceiling. The producer (`runPlusUpsellCron`)
 * now only scans ids + enqueues; `plusUpsellOneUser` runs the exact
 * per-candidate body (dedup check, angle selection, send, dedup insert) in
 * the fanout consumer, one user at a time.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import { ledgerForUser } from "@/lib/db/ledger";
import {
  PLUS_UPSELL_SUBJECTS,
  type PlusUpsellAngle,
} from "@/lib/email/templates/plus-upsell";
import { scanAndEnqueue } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.plus-upsell" });

export interface PlusUpsellEnv {
  DB_CORE:     D1Database;
  /** account_holdings lives in compound-ledger — probed per-candidate via
   *  the ledgerForUser seam for the manual-holdings signal. */
  DB_LEDGER:   D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  FANOUT_QUEUE?: Queue<unknown>;
}

/** Producer page size — ids per keyset-pagination scan. The expensive
 *  per-user work (angle detection + send) runs later in the fanout
 *  consumer, so this just bounds the producer's own result-set size. */
const SCAN_PAGE = 1_000;

async function alreadySent(db: D1Database, userId: string): Promise<boolean> {
  // Once EVER per user across BOTH angles — the LIKE matches any
  // `plus_upsell:<angle>:…` subject.
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE 'plus_upsell:%'
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ hit: number }>();
  return !!row;
}

/** Manual-holdings probe (compound-ledger): any account_holdings row the
 *  Plaid sync did NOT write. Indexed point query via the sharding seam. */
async function hasManualHoldings(env: PlusUpsellEnv, userId: string): Promise<boolean> {
  const row = await ledgerForUser(userId, env)
    .prepare(
      `SELECT 1 AS hit FROM account_holdings
       WHERE user_id = ? AND (source IS NULL OR source != 'plaid')
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ hit: number }>();
  return !!row;
}

/** Manual-property probe (compound-core): a property account the user
 *  values by hand (AVM auto-sync off). Only checked when the investments
 *  signal is absent — mirrors the original angle-preference short-circuit. */
async function hasManualProperty(env: PlusUpsellEnv, userId: string): Promise<boolean> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT 1 AS hit FROM accounts a
       WHERE a.user_id = ? AND a.subtype = 'property' AND a.home_value_auto_sync = 0
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ hit: number }>();
  return !!row;
}

/**
 * Base tier in scan form (mirrors lib/billing/tier.ts): granting own sub +
 * plan_tier='base', minus household members inheriting the owner's Plus.
 * The owner-Plus exclusion is a NOT EXISTS (never a LEFT-JOIN NOT(...) —
 * NULL-propagation would silently drop every non-household user).
 */
async function pickCandidateIds(env: PlusUpsellEnv, cursor: string, limit: number): Promise<string[]> {
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id
       FROM profiles p
       JOIN subscriptions s ON s.user_id = p.id
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       WHERE s.status IN ('active','trialing')
         AND s.plan_tier = 'base'
         AND p.role NOT IN ('coach','admin')
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND NOT EXISTS (
           SELECT 1 FROM households h
           JOIN subscriptions os ON os.user_id = h.owner_id
           WHERE h.id = p.household_id AND h.owner_id <> p.id
             AND os.status IN ('active','trialing') AND os.plan_tier = 'plus'
         )
         AND p.id > ?
       ORDER BY p.id
       LIMIT ?`,
    )
    .bind(cursor, limit)
    .all<{ user_id: string }>();
  return (results ?? []).map((r) => r.user_id);
}

/**
 * Detect the strongest Plus-demand angle + send the once-ever upsell for one
 * user. Runs in the fanout consumer. The dedup INSERT is written AFTER a
 * successful enqueue, so a thrown error (queue down, D1 blip) leaves no
 * dedup row and the message retries via the fanout queue.
 */
export async function plusUpsellOneUser(userId: string, env: PlusUpsellEnv): Promise<void> {
  if (await alreadySent(env.DB_CORE, userId)) return;

  // Strongest angle present: manual holdings (recurring manual-entry pain)
  // beats a manually-valued property. Neither → no demand signal → not a
  // candidate this run (stateless, re-evaluated next Tuesday via the
  // producer's unchanged eligibility scan).
  const angle: PlusUpsellAngle | null = (await hasManualHoldings(env, userId))
    ? "investments"
    : (await hasManualProperty(env, userId))
      ? "property"
      : null;
  if (!angle) return;

  const profile = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ full_name: string | null }>();
  const firstName = (profile?.full_name?.split(" ")[0] ?? "there").trim() || "there";

  await env.EMAIL_QUEUE.send({
    type:      "plus_upsell",
    userId,
    firstName,
    angle,
  });

  // Producer-side once-ever dedup marker, written after the enqueue. The
  // angle is recorded in the subject for support/analytics, but alreadySent's
  // LIKE ignores it — one email ever, not one per angle.
  await env.DB_CORE
    .prepare(
      `INSERT INTO notification_log
         (id, user_id, notification_type, sent_at, email_subject)
       VALUES (?, ?, 'reengagement', ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      new Date().toISOString(),
      `plus_upsell:${angle}:${PLUS_UPSELL_SUBJECTS[angle]}`,
    )
    .run();
}

/**
 * Producer: keyset-scan every base-tier candidate and enqueue one
 * `plus_upsell` fanout message each. Angle detection + send + dedup all run
 * in the consumer via plusUpsellOneUser.
 */
export async function runPlusUpsellCron(env: PlusUpsellEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const enqueued = await scanAndEnqueue(
    env.FANOUT_QUEUE,
    (cursor, limit) => pickCandidateIds(env, cursor, limit),
    (userId) => ({ kind: "plus_upsell", userId }),
    SCAN_PAGE,
  );
  log.info("plus_upsell_enqueued", { count: enqueued });
}
