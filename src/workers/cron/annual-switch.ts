/**
 * Monthly→annual switch nudge (monthly, one email, once ever per user).
 *
 * Runs on the 2nd of each month from the 09:00 UTC dispatcher
 * (queue-consumer.ts) — deliberately OFF the day-1 monthly-report burst so
 * the per-recipient MARKETING_DAILY_CAP never forces a choice between the
 * report and this nudge.
 *
 * Audience (computed at scan time, no enrollment table): consumers on the
 * MONTHLY billing cycle (`subscriptions.plan = 'monthly'` — the cycle lives
 * in `plan`, orthogonal to `plan_tier`) whose sub is `active` (not trialing —
 * a trialer hasn't paid a month yet, so "you've been paying monthly" would
 * read wrong), with tenure ≥ ANNUAL_SWITCH_MIN_TENURE_DAYS (90; the
 * subscriptions row's created_at — user_id is UNIQUE so the row's age is the
 * subscription relationship's age) and NO pending cancellation
 * (`cancel_at_period_end = 0` — nudging someone who already decided to leave
 * is noise at best). Standard consumer-drip gates apply: role NOT IN
 * ('coach','admin') (also covers the founder-admin), not deletion-scheduled,
 * product_updates subscribed.
 *
 * Once ever via notification_log (`reengagement`,
 * subject `annual_switch:…`); switching plans (or cancelling) drops the user
 * out of the scan for free. Delivery: `type:"annual_switch"` through the
 * standard sendQueuedEmail pipeline (USER_DRIP_TYPES — marketing safeguards +
 * the profiles product_updates unsubscribe footer + KV send-idempotency
 * marker `email_sent:annual_switch:<email>:`). Body in
 * lib/email/templates/annual-switch.ts — the savings figure is derived per
 * tier from pricing-constants (12 × monthly − annual), never hard-coded. This
 * is the email complement of the in-app AnnualUpsellBanner.
 *
 * Producer/consumer split (2026-07-10 perf audit): the pre-fanout scan
 * ALREADY had a correct per-user "already switched/emailed" dedup
 * (`alreadySent`, a notification_log LIKE check) — the bug was that it ran
 * INLINE: a `for (;;)` loop kept pulling successive 200-row pages and
 * running dedup-check/send/insert for EVERY row of EVERY page in the SAME
 * cron invocation, re-scanning the entire eligible cohort (including users
 * already dedup-skipped in prior months) every run with no per-invocation
 * bound. Converting to the fanout pattern doesn't change the dedup logic at
 * all (still the same notification_log LIKE check, just relocated
 * unchanged into `annualSwitchOneUser`) — pagination alone fixes the
 * subrequest math: the producer (`runAnnualSwitchCron`) now only scans ids +
 * enqueues (cheap, O(pages)), and the per-candidate dedup/send/insert work
 * — including the re-check of already-notified users — runs one user at a
 * time in the fanout consumer, each with its own budget, so the re-scan
 * cost is bounded per message instead of accumulating in one invocation.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  ANNUAL_SWITCH_MIN_TENURE_DAYS,
  annualSwitchSubject,
} from "@/lib/email/templates/annual-switch";
import { scanAndEnqueue } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.annual-switch" });

export interface AnnualSwitchEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  FANOUT_QUEUE?: Queue<unknown>;
}

/** Producer page size — ids per keyset-pagination scan. The expensive
 *  per-user work (dedup re-check + send) runs later in the fanout consumer,
 *  so this just bounds the producer's own result-set size. */
const SCAN_PAGE = 1_000;
const DAY_MS = 86_400_000;

async function alreadySent(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE 'annual_switch:%'
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidateIds(env: AnnualSwitchEnv, cursor: string, limit: number): Promise<string[]> {
  const tenureCutoffIso = new Date(
    Date.now() - ANNUAL_SWITCH_MIN_TENURE_DAYS * DAY_MS,
  ).toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id
       FROM subscriptions s
       JOIN profiles p ON p.id = s.user_id
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       WHERE s.plan = 'monthly'
         AND s.status = 'active'
         AND s.cancel_at_period_end = 0
         AND s.created_at <= ?
         AND p.role NOT IN ('coach','admin')
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND p.id > ?
       ORDER BY p.id
       LIMIT ?`,
    )
    .bind(tenureCutoffIso, cursor, limit)
    .all<{ user_id: string }>();
  return (results ?? []).map((r) => r.user_id);
}

/**
 * Re-verify the once-ever dedup + send the annual-switch nudge for one user.
 * Runs in the fanout consumer. The dedup INSERT is written AFTER a
 * successful enqueue, so a thrown error (queue down, D1 blip) leaves no
 * dedup row and the message retries via the fanout queue.
 */
export async function annualSwitchOneUser(userId: string, env: AnnualSwitchEnv): Promise<void> {
  if (await alreadySent(env.DB_CORE, userId)) return;

  // full_name/plan_tier aren't in the fanout message (the producer scan
  // only carries the id) — the row is re-read fresh here, which also
  // gracefully skips a user whose subscription vanished between scan and
  // processing (cancelled/deleted in the interim).
  const row = await env.DB_CORE
    .prepare(
      `SELECT p.full_name, s.plan_tier
       FROM subscriptions s
       JOIN profiles p ON p.id = s.user_id
       WHERE s.user_id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ full_name: string | null; plan_tier: string }>();
  if (!row) return;

  const firstName = (row.full_name?.split(" ")[0] ?? "there").trim() || "there";

  await env.EMAIL_QUEUE.send({
    type:      "annual_switch",
    userId,
    firstName,
    tier:      row.plan_tier,
  });

  // Producer-side once-ever dedup marker, written after the enqueue.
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
      `annual_switch:${annualSwitchSubject(row.plan_tier)}`,
    )
    .run();
}

/**
 * Producer: keyset-scan every monthly-cycle candidate and enqueue one
 * `annual_switch` fanout message each. The once-ever dedup re-check + send
 * run in the consumer via annualSwitchOneUser.
 */
export async function runAnnualSwitchCron(env: AnnualSwitchEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const enqueued = await scanAndEnqueue(
    env.FANOUT_QUEUE,
    (cursor, limit) => pickCandidateIds(env, cursor, limit),
    (userId) => ({ kind: "annual_switch", userId }),
    SCAN_PAGE,
  );
  log.info("annual_switch_enqueued", { count: enqueued });
}
