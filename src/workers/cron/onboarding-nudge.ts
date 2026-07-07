/**
 * Onboarding-abandonment nudge email (growth plan WS-5).
 *
 * Companion to `emitOnboardingAbandoned` (budget-method-events.ts): the same
 * 24–48h sliding window over incomplete `budget_setup` rows, but this one
 * EMAILS the user instead of just counting them. Window-based once-only, same
 * trade-off as the analytics emitters (a missed cron night drops that
 * night's nudges). A `notification_log` row (type 'reengagement', subject
 * 'onboarding_nudge:…') makes the nudge once-per-user-EVER — a user who
 * abandons a second setup months later isn't re-nudged — and doubles as
 * dedupe against a double cron run.
 *
 * The CTA links to /app: the middleware onboarding gate routes an incomplete
 * first-timer straight back into the wizard from there, and a method-change
 * re-setup lands on the dashboard's own resume affordances — one URL serves
 * both abandonment flavors. Copy is method-neutral (trademark rule).
 * Transactional (NOT in MARKETING_TYPES): a setup nudge to a day-old trial
 * account — no List-Unsubscribe, mirroring the trial-email treatment, and it
 * stays on the Resend path (never Cloudflare Email Sending).
 */

import type { AnalyticsEngineDataset, D1Database, Queue } from "@cloudflare/workers-types";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.onboarding-nudge" });

interface OnboardingNudgeEnv {
  DB_CORE: D1Database;
  EMAIL_QUEUE: Queue<unknown>;
  ANALYTICS?: AnalyticsEngineDataset;
}

const DAY_MS = 86_400_000;
const SCAN_LIMIT = 1_000;

export async function sendOnboardingAbandonedNudges(env: OnboardingNudgeEnv): Promise<void> {
  let rows: Array<{ user_id: string; full_name: string | null }>;
  try {
    const now = Date.now();
    const windowEnd   = new Date(now - 1 * DAY_MS).toISOString();
    const windowStart = new Date(now - 2 * DAY_MS).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT bs.user_id, p.full_name
         FROM budget_setup bs
         JOIN profiles p ON p.id = bs.user_id
         WHERE bs.completed_at IS NULL AND bs.archived_at IS NULL AND bs.cancelled_at IS NULL
           AND bs.created_at >= ? AND bs.created_at < ?
         LIMIT ?`,
      )
      .bind(windowStart, windowEnd, SCAN_LIMIT)
      .all<{ user_id: string; full_name: string | null }>();
    rows = results ?? [];
  } catch (err) {
    log.error("nudge_scan_failed", { err });
    return;
  }

  let sent = 0;
  for (const row of rows) {
    try {
      if (await alreadyNudged(env.DB_CORE, row.user_id)) continue;
      const firstName = (row.full_name?.split(" ")[0] ?? "there").trim() || "there";

      await env.EMAIL_QUEUE.send({
        type:      "onboarding_nudge",
        userId:    row.user_id,
        firstName,
      });

      await env.DB_CORE
        .prepare(
          `INSERT INTO notification_log (id, user_id, notification_type, sent_at, email_subject)
           VALUES (?, ?, 'reengagement', ?, ?)`,
        )
        .bind(crypto.randomUUID(), row.user_id, new Date().toISOString(), "onboarding_nudge:finish-setup")
        .run();

      trackEvent(env, "onboarding.nudge_sent", { user_id: row.user_id });
      sent++;
    } catch (err) {
      log.error("nudge_failed", { userId: row.user_id, err });
    }
  }
  if (sent > 0) log.info("onboarding_nudges_sent", { count: sent });
}

async function alreadyNudged(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE 'onboarding_nudge:%'
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ hit: number }>();
  return !!row;
}
