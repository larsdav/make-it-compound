/**
 * Daily trial-to-paid email sequence.
 *
 * Folded into the daily 02:00 UTC cron rather than its own trigger — three
 * cheap range queries on `subscriptions.trial_ends_at` is much lighter than
 * three separate cron jobs and avoids triple-firing risk.
 *
 *   • Day 11 of 14 → ~3 days before trial_ends_at → "3 days left"
 *   • Day 13 of 14 → ~1 day  before trial_ends_at → "Last day"
 *   • Day 14       → trial ended today           → "Your trial has ended"
 *
 * Dedup via `notification_log.notification_type` rows tagged
 * `trial_day_11` / `trial_day_13` / `trial_day_14`.
 *
 * IMPORTANT: notification_type column has a CHECK constraint listing only
 * mid_month_nudge / win_of_week / monthly_report / reengagement — we map
 * trial sends to `reengagement` (still semantically accurate) and put the
 * specific stage in `email_subject`. This avoids a schema migration.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";

interface TrialEmailEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

type Stage = "day_11" | "day_13" | "day_14";

interface Candidate {
  user_id:       string;
  full_name:     string | null;
  trial_ends_at: string;
}

const STAGE_OFFSET_DAYS: Record<Stage, number> = {
  day_11:  3,   // 3 days before trial end
  day_13:  1,
  day_14:  0,
};

const STAGE_SUBJECT: Record<Stage, (firstName: string) => string> = {
  day_11: (n) => `3 days left in your trial, ${n}`,
  day_13: ()  => `Last day of your Compound trial`,
  day_14: ()  => `Your trial has ended`,
};

async function alreadySent(
  db: D1Database, userId: string, stage: Stage,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `trial:${stage}:%`)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(env: TrialEmailEnv, stage: Stage): Promise<Candidate[]> {
  // Window: trial_ends_at falls on the target date (UTC).
  const target = new Date();
  target.setUTCDate(target.getUTCDate() + STAGE_OFFSET_DAYS[stage]);
  const yyyy_mm_dd = target.toISOString().slice(0, 10);

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT s.user_id, p.full_name, s.trial_ends_at
       FROM subscriptions s
       JOIN profiles p ON p.id = s.user_id
       WHERE s.status = 'trialing'
         AND s.trial_ends_at LIKE ?
       LIMIT 500`,
    )
    .bind(`${yyyy_mm_dd}%`)
    .all<Candidate>();
  return results ?? [];
}

async function sendStage(env: TrialEmailEnv, stage: Stage): Promise<number> {
  const candidates = await pickCandidates(env, stage);
  let sent = 0;
  for (const c of candidates) {
    try {
      if (await alreadySent(env.DB_CORE, c.user_id, stage)) continue;
      const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

      await env.EMAIL_QUEUE.send({
        type:    "trial_email",
        stage,                       // day_11 | day_13 | day_14
        userId:  c.user_id,
        firstName,
        subject: STAGE_SUBJECT[stage](firstName),
      });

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
          `trial:${stage}:${STAGE_SUBJECT[stage](firstName)}`,
        )
        .run();

      // On day-14, flip status to `cancelled` so admin metrics + UI reflect
      // the lapse. The gate's date check (`trial_ends_at < now`) is the
      // authoritative cut-off so a missed cron run doesn't leave access
      // open — this just keeps the row consistent with reality. Only
      // touches subs that haven't been upgraded to a paid Stripe plan.
      if (stage === "day_14") {
        await env.DB_CORE
          .prepare(
            `UPDATE subscriptions
             SET status       = 'cancelled',
                 cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                 updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE user_id = ?
               AND status = 'trialing'
               AND stripe_subscription_id IS NULL`,
          )
          .bind(c.user_id)
          .run();
      }

      sent++;
    } catch (err) {
      console.error(`[trial-emails:${stage}] user=${c.user_id} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return sent;
}

export async function runTrialEmailSequence(env: TrialEmailEnv): Promise<void> {
  const [d11, d13, d14] = await Promise.all([
    sendStage(env, "day_11"),
    sendStage(env, "day_13"),
    sendStage(env, "day_14"),
  ]);
  console.log(`[trial-emails] day_11=${d11} day_13=${d13} day_14=${d14}`);
}
