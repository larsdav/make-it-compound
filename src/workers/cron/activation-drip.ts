/**
 * Consumer activation drip (day 1/3/7 after signup).
 *
 * Runs daily from the 09:00 UTC dispatcher (queue-consumer.ts). Targets the
 * classic stall — signed up, never connected a bank — with three nudges:
 *
 *   • Day 1 → "Get your first budget win" — connect a bank (read-only via
 *              Plaid, encrypted, we never see credentials; ~2 minutes).
 *   • Day 3 → "Pick the budgeting method that fits you" — one line per
 *              method (envelope, zero-based, 50/30/20, pay-yourself-first).
 *   • Day 7 → personal founder note ("What's in the way?") — zero features
 *              pitched; the consumer routes replies to a read inbox.
 *
 * Audience is computed at send time (winback pattern — no enrollment table):
 * consumer profiles (role NOT IN coach/admin) created in each step's window,
 * not deletion-scheduled, not unsubscribed
 * (COALESCE(notification_preferences.product_updates_enabled, 1) = 1 — the
 * same gate winback uses; the one-click List-Unsubscribe endpoint flips it),
 * and NOT yet activated. "Activated" = onboarding completed
 * (profiles.onboarding_completed_at) AND ≥1 Plaid Item connected (status !=
 * 'disconnected') — a user who activates mid-sequence drops out of the scan,
 * so suppression of later steps comes free. Household members whose OWNER
 * has a connected Item are excluded too (the household shares one budget +
 * bank data — they're covered; same LEFT JOIN shape as winback's
 * owner-coverage rule).
 *
 * Windows carry tolerance (coach-nurture's stretch-not-skip property): each
 * step selects profiles aged [offset, offset + ACTIVATION_WINDOW_TOLERANCE_DAYS)
 * days, so a missed cron day delays that step by a day instead of dropping
 * the cohort (winback/trial's exact-date LIKE window skips it). Windows are
 * half-open and non-overlapping, so one run sends at most one step per user;
 * dedup mirrors winback — notification_log rows typed `reengagement` with
 * email_subject `activation:<step>:…` make each step once-per-user-ever and
 * cover a double cron run.
 *
 * Delivery flows through the standard sendQueuedEmail pipeline
 * (type:"activation_nudge"), inheriting suppressOutboundMessaging, bounce
 * suppression, the Resend plan-limit gate, the per-recipient daily cap, and
 * the provider-agnostic KV send-idempotency marker
 * (`email_sent:activation_nudge:<email>:<step>`). Resend-only by design (via
 * USER_DRIP_TYPES, deliberately NOT in MARKETING_TYPES/the Cloudflare split):
 * day 7 needs the personal reply_to and volume is one email per new signup
 * per step. Bodies live in lib/email/templates/activation-drip.ts.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  ACTIVATION_STEPS,
  ACTIVATION_STEP_OFFSET_DAYS,
  ACTIVATION_STEP_SUBJECTS,
  type ActivationStep,
} from "@/lib/email/templates/activation-drip";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.activation-drip" });

export interface ActivationDripEnv {
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

/**
 * Days past a step's offset during which the step still sends (profiles aged
 * [offset, offset + tolerance) match). 2 keeps the three windows contiguous
 * with the day-1 → day-3 gap and non-overlapping, so a missed cron day
 * stretches the sequence rather than skipping a step, and no run ever sends
 * two steps to one user.
 */
export const ACTIVATION_WINDOW_TOLERANCE_DAYS = 2;

const PAGE = 500;
const DAY_MS = 86_400_000;

interface Candidate {
  user_id:   string;
  full_name: string | null;
}

async function alreadySent(db: D1Database, userId: string, step: ActivationStep): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS hit FROM notification_log
       WHERE user_id = ? AND notification_type = 'reengagement'
         AND email_subject LIKE ?
       LIMIT 1`,
    )
    .bind(userId, `activation:${step}:%`)
    .first<{ hit: number }>();
  return !!row;
}

async function pickCandidates(env: ActivationDripEnv, step: ActivationStep, cursor: string): Promise<Candidate[]> {
  // Half-open signup window for this step: profile age in
  // [offset, offset + tolerance) days → created_at in (oldest, newest].
  const now = Date.now();
  const newestIso = new Date(now - ACTIVATION_STEP_OFFSET_DAYS[step] * DAY_MS).toISOString();
  const oldestIso = new Date(now - (ACTIVATION_STEP_OFFSET_DAYS[step] + ACTIVATION_WINDOW_TOLERANCE_DAYS) * DAY_MS).toISOString();

  // Not-activated = NOT (onboarding completed AND ≥1 connected Plaid Item);
  // status != 'disconnected' counts needs_reauth — they DID connect a bank,
  // so the "connect your bank" drip would read wrong (reauth mail is the
  // stale-items/dormant crons' job). The household clause skips members
  // whose owner has a connected Item (shared budget — they're covered).
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id, p.full_name
       FROM profiles p
       LEFT JOIN notification_preferences np ON np.user_id = p.id
       LEFT JOIN households h ON h.id = p.household_id AND h.owner_id <> p.id
       WHERE p.role NOT IN ('coach','admin')
         AND p.created_at > ? AND p.created_at <= ?
         AND p.deletion_scheduled_at IS NULL
         AND COALESCE(np.product_updates_enabled, 1) = 1
         AND NOT (
           p.onboarding_completed_at IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM plaid_items pi
             WHERE pi.user_id = p.id AND pi.status != 'disconnected'
           )
         )
         AND NOT (
           h.id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM plaid_items oi
             WHERE oi.user_id = h.owner_id AND oi.status != 'disconnected'
           )
         )
         AND p.id > ?
       ORDER BY p.id
       LIMIT ?`,
    )
    .bind(oldestIso, newestIso, cursor, PAGE)
    .all<Candidate>();
  return results ?? [];
}

async function sendStep(env: ActivationDripEnv, step: ActivationStep): Promise<number> {
  // Keyset-paginate by user id until a short page (winback pattern) so a big
  // signup day is fully covered rather than capped.
  let cursor = "";
  let sent = 0;
  for (;;) {
    const candidates = await pickCandidates(env, step, cursor);
    if (candidates.length === 0) break;
    for (const c of candidates) {
      try {
        if (await alreadySent(env.DB_CORE, c.user_id, step)) continue;
        const firstName = (c.full_name?.split(" ")[0] ?? "there").trim() || "there";

        await env.EMAIL_QUEUE.send({
          type:      "activation_nudge",
          step,
          userId:    c.user_id,
          firstName,
        });

        // Producer-side dedup marker (mirrors winback/trial): written after a
        // successful enqueue; the queue's KV idempotency covers delivery retries.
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
            `activation:${step}:${ACTIVATION_STEP_SUBJECTS[step]}`,
          )
          .run();

        sent++;
      } catch (err) {
        // Per-user isolation — one failure never aborts the stage. The dedup
        // row was not written, so the tolerance window retries tomorrow.
        log.error("user_step_failed", { step, userId: c.user_id, err });
      }
    }
    if (candidates.length < PAGE) break;
    cursor = candidates[candidates.length - 1]!.user_id;
  }
  return sent;
}

export async function runActivationDripCron(env: ActivationDripEnv): Promise<void> {
  const [d1, d3, d7] = await Promise.all(
    ACTIVATION_STEPS.map((step) => sendStep(env, step)),
  );
  log.info("activation_drip_complete", { day_1: d1, day_3: d3, day_7: d7 });
}
