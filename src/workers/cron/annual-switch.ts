/**
 * Monthly→annual switch nudge (monthly, one email, once ever per user).
 *
 * Runs on the 2nd of each month from the 09:00 UTC dispatcher
 * (queue-consumer.ts) — deliberately OFF the day-1 monthly-report burst so
 * the per-recipient MARKETING_DAILY_CAP never forces a choice between the
 * report and this nudge.
 *
 * Audience (computed at send time, no enrollment table): consumers on the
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
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  ANNUAL_SWITCH_MIN_TENURE_DAYS,
  annualSwitchSubject,
} from "@/lib/email/templates/annual-switch";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.annual-switch" });

export interface AnnualSwitchEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

const PAGE = 200;
const DAY_MS = 86_400_000;

interface Candidate {
  user_id:   string;
  full_name: string | null;
  plan_tier: string;
}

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

async function pickCandidates(env: AnnualSwitchEnv, cursor: string): Promise<Candidate[]> {
  const tenureCutoffIso = new Date(
    Date.now() - ANNUAL_SWITCH_MIN_TENURE_DAYS * DAY_MS,
  ).toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name, s.plan_tier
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
    .bind(tenureCutoffIso, cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

export async function runAnnualSwitchCron(env: AnnualSwitchEnv): Promise<void> {
  // Keyset-paginate by user id until a short page (winback pattern).
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:      "annual_switch",
          userId:    c.user_id,
          firstName,
          tier:      c.plan_tier,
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
            c.user_id,
            new Date().toISOString(),
            `annual_switch:${annualSwitchSubject(c.plan_tier)}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-user isolation — one failure never aborts the run; the dedup
        // row was not written, so next month's run retries.
        log.error("annual_switch_failed", { userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  log.info("annual_switch_complete", { sent });
}
