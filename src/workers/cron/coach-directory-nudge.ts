/**
 * Struggling-user → coach-directory nudge (monthly, at most once per 6
 * months per user).
 *
 * Runs on the 3rd of each month from the 09:00 UTC dispatcher
 * (queue-consumer.ts) — off the day-1 report burst and the day-2 annual
 * nudge, so the per-recipient MARKETING_DAILY_CAP never stacks these.
 *
 * ── Over-budget detection: the precomputed threshold-alert history ──────────
 * The budget-judgment MATH CONTRACT (CLAUDE.md "Budget-threshold alerts")
 * says any over-budget judgment must reuse the budget page's envelope math
 * (`amount_cents + rollover_cents`, budgetSpendExclusionClause, refund
 * netting, split folding). This cron deliberately does NOT recompute spend:
 * `checkBudgetThresholds` (lib/budget/threshold-alerts.ts) already runs that
 * exact math after every sync and records each over-budget crossing as a
 * deterministic notification id — `budget-over-<categoryId>-<YYYY-MM>` (or
 * `budget-over-pyf-<YYYY-MM>` for Pay-Yourself-First), type
 * `budget_threshold_over`, in compound-notifs. Counting THOSE rows is the
 * cheaper precomputed signal (and the exact approach the in-app contextual
 * coach nudge — maybeCoachNudge in the same file — already uses), and it can
 * never disagree with what the user's own alerts said.
 *
 * "Over budget in ≥3 consecutive recent months" = at least one
 * budget_threshold_over row in EACH of the last COACH_DIRECTORY_NUDGE_MONTHS
 * (3) COMPLETED months (the current month is barely 3 days old on run day,
 * so it never counts). Known under-selection (accepted): alert rows only
 * exist when `inapp_budget_alerts_enabled` was on, and the notifications
 * retention policy (180d unread / 30d dismissed — docs/data-retention.md)
 * can erase a dismissed alert from the oldest month. Both err toward
 * MISSING a struggling user, never toward wrongly emailing one.
 *
 * ── Gates ────────────────────────────────────────────────────────────────────
 *   • No coach_connections row in ANY status except 'removed' (pending or
 *     active = they already have/are getting a coach — the nudge is noise).
 *   • role NOT IN ('coach','admin') — excludes coaches and the founder-admin.
 *   • Access-granting own sub (active/trialing) — the CTA is an in-app
 *     directory; a lapsed user can't act on it. (The founder half of
 *     ENGAGEMENT_ELIGIBLE_SQL is deliberately dropped: the founder must NOT
 *     receive this one.)
 *   • Not deletion-scheduled; product_updates subscribed.
 *   • At most once per 6 months (COACH_DIRECTORY_NUDGE_RESEND_DAYS window on
 *     the notification_log dedup, NOT once-ever — a user still over budget
 *     six months later deserves one more gentle offer).
 *   • Batch cap (COACH_DIRECTORY_NUDGE_BATCH_CAP) with a log line — the
 *     remainder re-qualifies next month.
 *
 * TONE: supportive, zero shame; the email NEVER names categories or amounts
 * (enforced by the template's input shape — it takes only firstName/siteUrl —
 * and the template test). Delivery: `type:"coach_directory_nudge"` through
 * the standard sendQueuedEmail pipeline (USER_DRIP_TYPES — marketing
 * safeguards + the profiles product_updates unsubscribe footer + KV
 * send-idempotency marker `email_sent:coach_directory_nudge:<email>:<YYYY-MM>`).
 * Body in lib/email/templates/coach-directory-nudge.ts.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  COACH_DIRECTORY_NUDGE_MONTHS,
  COACH_DIRECTORY_NUDGE_RESEND_DAYS,
  COACH_DIRECTORY_NUDGE_SUBJECT,
} from "@/lib/email/templates/coach-directory-nudge";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.coach-directory-nudge" });

export interface CoachDirectoryNudgeEnv {
  DB_CORE:     D1Database;
  /** The threshold-alert history (deterministic `budget-over-…` notification
   *  ids) lives in compound-notifs. */
  DB_NOTIFS:   D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

const PAGE = 200;
const DAY_MS = 86_400_000;

/** Max emails per run — a runaway-selection backstop; the log line makes a
 *  capped run visible. Remainder re-qualifies next month. */
export const COACH_DIRECTORY_NUDGE_BATCH_CAP = 200;

/** The last `n` COMPLETED months as "YYYY-MM", most recent first. */
export function completedMonths(now: Date, n: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    const idx = now.getUTCFullYear() * 12 + now.getUTCMonth() - i;
    out.push(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}

interface EligibleRow {
  user_id:   string;
  full_name: string | null;
}

/** 6-month window dedup (NOT once-ever): a prior send inside the window skips. */
async function sentWithinWindow(db: D1Database, userId: string): Promise<boolean> {
  const windowStartIso = new Date(
    Date.now() - COACH_DIRECTORY_NUDGE_RESEND_DAYS * DAY_MS,
  ).toISOString();
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE 'coach_directory_nudge:%'
         AND sent_at > ?
       LIMIT 1`,
    )
    .bind(userId, windowStartIso)
    .first<{ hit: number }>();
  return !!row;
}

/**
 * Page of user ids with an over-budget threshold alert in EVERY one of the
 * given months (consecutive by construction). The deterministic alert ids end
 * in the month (`…-YYYY-MM`), so `substr(id, -7)` is the month key.
 */
async function pickOverBudgetUsers(
  env: CoachDirectoryNudgeEnv,
  months: string[],
  cursor: string,
): Promise<string[]> {
  const placeholders = months.map(() => "?").join(",");
  const { results } = await env.DB_NOTIFS
    .prepare(
      `SELECT user_id FROM notifications
       WHERE type = 'budget_threshold_over'
         AND id LIKE 'budget-over-%'
         AND substr(id, -7) IN (${placeholders})
         AND user_id > ?
       GROUP BY user_id
       HAVING COUNT(DISTINCT substr(id, -7)) = ?
       ORDER BY user_id
       LIMIT ?`,
    )
    .bind(...months, cursor, months.length, PAGE)
    .all<{ user_id: string }>();
  return (results ?? []).map((r) => r.user_id);
}

/** Apply the compound-core gates to a page of candidate ids (cross-DB — the
 *  alert scan lives in compound-notifs, profiles/connections in core). */
async function filterEligible(
  env: CoachDirectoryNudgeEnv,
  userIds: string[],
): Promise<EligibleRow[]> {
  if (userIds.length === 0) return [];
  const placeholders = userIds.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       WHERE p.id IN (${placeholders})
         AND p.role NOT IN ('coach','admin')
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND EXISTS (
           SELECT 1 FROM subscriptions s
           WHERE s.user_id = p.id AND s.status IN ('active','trialing')
         )
         AND NOT EXISTS (
           SELECT 1 FROM coach_connections cc
           WHERE cc.customer_id = p.id AND cc.status != 'removed'
         )
       ORDER BY p.id`,
    )
    .bind(...userIds)
    .all<EligibleRow>();
  return results ?? [];
}

export async function runCoachDirectoryNudgeCron(env: CoachDirectoryNudgeEnv): Promise<void> {
  const months = completedMonths(new Date(), COACH_DIRECTORY_NUDGE_MONTHS);

  let cursor = "";
  let sent = 0;
  let capped = false;
  outer: for (;;) {
    const candidateIds = await pickOverBudgetUsers(env, months, cursor);
    if (candidateIds.length === 0) break;
    const eligible = await filterEligible(env, candidateIds);
    for (const c of eligible) {
      try {
        if (sent >= COACH_DIRECTORY_NUDGE_BATCH_CAP) {
          capped = true;
          break outer;
        }
        if (await sentWithinWindow(env.DB_CORE, c.user_id)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:      "coach_directory_nudge",
          userId:    c.user_id,
          firstName,
        });

        // Producer-side dedup marker (the 6-month window reads sent_at),
        // written after the enqueue.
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
            `coach_directory_nudge:${COACH_DIRECTORY_NUDGE_SUBJECT}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-user isolation — one failure never aborts the run; the dedup
        // row was not written, so next month's run retries.
        log.error("coach_directory_nudge_failed", { userId: c.user_id, err });
      }
    }
    if (candidateIds.length < PAGE) break;
    cursor = candidateIds[candidateIds.length - 1]!;
  }

  if (capped) {
    log.warn("coach_directory_nudge_cap_reached", {
      cap: COACH_DIRECTORY_NUDGE_BATCH_CAP,
      sent,
      months,
    });
  }
  log.info("coach_directory_nudge_complete", { sent, months });
}
