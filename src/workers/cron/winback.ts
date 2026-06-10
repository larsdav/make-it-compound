/**
 * Post-cancellation win-back email sequence.
 *
 * Runs daily from the 09:00 UTC dispatcher (see queue-consumer.ts). Targets
 * PAID consumer subscriptions that were cancelled (stripe_subscription_id
 * IS NOT NULL — trial lapses already get the trial day-7 email) and are
 * still cancelled:
 *
 *   • Day 7  → "We kept your data safe"
 *   • Day 30 → "Your budget is still here" (only if not resubscribed —
 *               a resubscribe flips the row off `cancelled`, which drops
 *               the user from the candidate scan naturally)
 *
 * Same exact-date window as the trial sequence: a missed cron day skips
 * that cohort rather than double-sending. Dedup mirrors trial-emails —
 * notification_log rows typed `reengagement` with email_subject
 * `winback:<stage>:…` (the CHECK constraint on notification_type doesn't
 * include a winback value; reengagement is semantically accurate).
 *
 * Exclusions: household members covered by their owner's live subscription
 * (they still have access — "come back" would be nonsense) and accounts
 * scheduled for deletion.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.winback" });

interface WinbackEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

type Stage = "day_7" | "day_30";

const STAGE_OFFSET_DAYS: Record<Stage, number> = {
  day_7:  7,
  day_30: 30,
};

const STAGE_SUBJECT: Record<Stage, string> = {
  day_7:  "We kept your data safe",
  day_30: "Your budget is still here",
};

interface Candidate {
  user_id:   string;
  full_name: string | null;
}

const PAGE = 500;

async function alreadySent(db: D1Database, userId: string, stage: Stage): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `winback:${stage}:%`)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(env: WinbackEnv, stage: Stage, cursor: string): Promise<Candidate[]> {
  const target = new Date();
  target.setUTCDate(target.getUTCDate() - STAGE_OFFSET_DAYS[stage]);
  const yyyy_mm_dd = target.toISOString().slice(0, 10);

  const nowIso = new Date().toISOString();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT s.user_id, p.full_name
       FROM subscriptions s
       JOIN profiles p ON p.id = s.user_id
       LEFT JOIN households h ON h.id = p.household_id AND h.owner_id <> p.id
       LEFT JOIN subscriptions os ON os.user_id = h.owner_id
       WHERE s.status = 'cancelled'
         AND s.stripe_subscription_id IS NOT NULL
         AND s.cancelled_at LIKE ?
         AND p.deletion_scheduled_at IS NULL
         AND NOT (
           h.id IS NOT NULL
           AND (
             os.status = 'active'
             OR (os.status = 'trialing' AND os.trial_ends_at > ?)
           )
         )
         AND s.user_id > ?
       ORDER BY s.user_id
       LIMIT ?`,
    )
    .bind(`${yyyy_mm_dd}%`, nowIso, cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

async function sendStage(env: WinbackEnv, stage: Stage): Promise<number> {
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, stage, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id, stage)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:    "winback",
          stage,
          userId:  c.user_id,
          firstName,
          subject: STAGE_SUBJECT[stage],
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
            `winback:${stage}:${STAGE_SUBJECT[stage]}`,
          )
          .run();

        sent++;
      } catch (err) {
        log.error("user_stage_failed", { stage, userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  return sent;
}

export async function runWinbackCron(env: WinbackEnv): Promise<void> {
  const [d7, d30] = await Promise.all([
    sendStage(env, "day_7"),
    sendStage(env, "day_30"),
  ]);
  log.info("winback_complete", { day_7: d7, day_30: d30 });
}
