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
 * Ledger probe cost: one indexed point query per base-tier candidate per run
 * (idx_account_holdings_account has a user_id prefix), via ledgerForUser —
 * never env.DB_LEDGER directly (sharding seam rule, lib/db/ledger.ts).
 *
 * Delivery: `type:"plus_upsell"` through the standard sendQueuedEmail
 * pipeline (USER_DRIP_TYPES — marketing safeguards + the profiles
 * product_updates unsubscribe footer + KV send-idempotency marker
 * `email_sent:plus_upsell:<email>:`). Body in
 * lib/email/templates/plus-upsell.ts (pricing from pricing-constants, never
 * hard-coded).
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import { ledgerForUser } from "@/lib/db/ledger";
import {
  PLUS_UPSELL_SUBJECTS,
  type PlusUpsellAngle,
} from "@/lib/email/templates/plus-upsell";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.plus-upsell" });

export interface PlusUpsellEnv {
  DB_CORE:     D1Database;
  /** account_holdings lives in compound-ledger — probed per-candidate via
   *  the ledgerForUser seam for the manual-holdings signal. */
  DB_LEDGER:   D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

const PAGE = 200;

interface Candidate {
  user_id:   string;
  full_name: string | null;
  /** 1 when the user has a property account that is NOT auto-synced (AVM). */
  has_manual_property: number;
}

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

async function pickCandidates(env: PlusUpsellEnv, cursor: string): Promise<Candidate[]> {
  // Base tier in scan form (mirrors lib/billing/tier.ts): granting own sub +
  // plan_tier='base', minus household members inheriting the owner's Plus.
  // The owner-Plus exclusion is a NOT EXISTS (never a LEFT-JOIN NOT(...) —
  // NULL-propagation would silently drop every non-household user).
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name,
              EXISTS (
                SELECT 1 FROM accounts a
                WHERE a.user_id = p.id AND a.subtype = 'property'
                  AND a.home_value_auto_sync = 0
              ) AS has_manual_property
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
    .bind(cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

export async function runPlusUpsellCron(env: PlusUpsellEnv): Promise<void> {
  // Keyset-paginate by user id until a short page (winback pattern).
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id)) continue;

        // Strongest angle present: manual holdings (recurring manual-entry
        // pain) beats a manually-valued property. Neither → no demand
        // signal → not a candidate this run (stateless, re-evaluated weekly).
        const angle: PlusUpsellAngle | null = (await hasManualHoldings(env, c.user_id))
          ? "investments"
          : c.has_manual_property === 1
            ? "property"
            : null;
        if (!angle) continue;

        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:      "plus_upsell",
          userId:    c.user_id,
          firstName,
          angle,
        });

        // Producer-side once-ever dedup marker, written after the enqueue.
        // The angle is recorded in the subject for support/analytics, but the
        // alreadySent LIKE ignores it — one email ever, not one per angle.
        await env.DB_CORE
          .prepare(
            `INSERT INTO notification_log
               (id, user_id, notification_type, sent_at, email_subject)
             VALUES (?, ?, 'reengagement', ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            c.user_id,
            new Date().toISOString(),
            `plus_upsell:${angle}:${PLUS_UPSELL_SUBJECTS[angle]}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-user isolation — one failure never aborts the run; the dedup
        // row was not written, so next week's run retries.
        log.error("plus_upsell_failed", { userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  log.info("plus_upsell_complete", { sent });
}
