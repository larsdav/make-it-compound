/**
 * Coach re-engagement drip (3 emails, day 3/10/21 after a /coaches/apply
 * application with no paid plan picked — marketing-plan Track A2; see
 * outreach/templates/reengagement-sequence.md; enrollment model in
 * lib/marketing/reengagement.ts + migration 0135).
 *
 * Runs daily from the 09:00 UTC dispatcher (queue-consumer.ts). Selects
 * `coach_reengagement_enrollments` rows (compound-audit) whose NEXT step is
 * due — `now >= enrolled_at + [3,10,21][last_step_sent]` days, not
 * unsubscribed, not completed, and not unsubscribed from the sibling
 * coach_nurture channel (same DB — one opt-out on either coach drip is
 * honored by both). Unlike the nurture cron the recipients ARE users, so
 * each due row is then gated against compound-core (D1 can't cross-DB join):
 *   • coach_subscriptions row exists (they picked a plan — even a later-
 *     cancelled one; churn is a different conversation)  → TERMINAL, stamp
 *     completed_at, never send.
 *   • application rejected / profiles row gone / deletion scheduled
 *     → TERMINAL, stamp completed_at.
 *   • notification_preferences.product_updates_enabled = 0 → treat as an
 *     unsubscribe (stamp unsubscribed_at) — the general marketing opt-out
 *     every coach-funnel cron honors.
 *   • application still 'pending' → DEFER (no send, no advance): plan
 *     selection is post-approval, so "pick a plan" mail while WE are the
 *     blocker would read wrong; the row stays due and re-checks tomorrow
 *     (the sequence stretches, mirroring the missed-cron-day property).
 *   • approved with no sub → send.
 *
 * Sends enqueue one `type:"coach_reengagement"` message per applicant onto
 * EMAIL_QUEUE. Delivery then flows through the standard sendQueuedEmail
 * Resend path, inheriting suppressOutboundMessaging (deployed dev never
 * mails real coaches), bounce suppression, the Resend plan-limit gate, the
 * per-recipient daily cap, and the provider-agnostic KV send-idempotency
 * marker (`email_sent:coach_reengagement:<email>:<step>`). Resend-only
 * (LEAD-style stored-token unsubscribe) — deliberately NOT in
 * MARKETING_TYPES, so never via the Cloudflare Email Sending split.
 *
 * Progression is stamped by THIS producer after a successful enqueue
 * (mirrors coach-nurture): `last_step_sent`/`last_sent_at` advance exactly
 * one step per run, and step 3 stamps `completed_at` (terminal). The UPDATE
 * is guarded on the row still holding the step we read (`AND last_step_sent
 * = ?`) so a concurrent run can't double-advance; the queue's KV idempotency
 * covers delivery retries. A missed cron day never skips a step — "due" is
 * >=, not an exact-date window — the sequence just stretches (one email per
 * day max per applicant).
 *
 * Bounded per invocation: BATCH_CAP applicants per run (repo cron rule);
 * overflow logs `coach_reengagement_capped` and is picked up tomorrow.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  COACH_REENGAGEMENT_STEP_COUNT,
  COACH_REENGAGEMENT_STEP_OFFSET_DAYS,
} from "@/lib/marketing/reengagement";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.coach-reengagement" });

export interface CoachReengagementCronEnv {
  DB_AUDIT:    D1Database;
  DB_CORE:     D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

/** Max applicants advanced per daily run (bounded-cron rule; overflow waits a day). */
export const COACH_REENGAGEMENT_BATCH_CAP = 200;

interface DueRow {
  id:                string;
  user_id:           string;
  email:             string;
  first_name:        string | null;
  unsubscribe_token: string;
  last_step_sent:    number;
}

interface CoreGateRow {
  application_status:      string;
  deletion_scheduled_at:   string | null;
  product_updates_enabled: number;
  has_subscription:        number;
}

/** `CASE last_step_sent WHEN 0 THEN 3 WHEN 1 THEN 10 …` — due-day offset for
 *  the NEXT step, built from the single source of truth in lib/marketing. */
const OFFSET_CASE =
  `CASE last_step_sent ${COACH_REENGAGEMENT_STEP_OFFSET_DAYS
    .map((days, i) => `WHEN ${i} THEN ${days}`)
    .join(" ")} END`;

/** Terminal skip: the sequence ends without (further) sends. First stamp wins. */
async function stampTerminal(
  db: D1Database,
  id: string,
  column: "completed_at" | "unsubscribed_at",
): Promise<void> {
  await db
    .prepare(
      `UPDATE coach_reengagement_enrollments
       SET ${column} = COALESCE(${column}, ?)
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), id)
    .run();
}

export async function runCoachReengagementCron(env: CoachReengagementCronEnv): Promise<void> {
  // Fetch one extra row so we can tell "exactly at cap" from "capped".
  const { results } = await env.DB_AUDIT
    .prepare(
      `SELECT id, user_id, email, first_name, unsubscribe_token, last_step_sent
       FROM coach_reengagement_enrollments e
       WHERE unsubscribed_at IS NULL
         AND completed_at IS NULL
         AND last_step_sent < ${COACH_REENGAGEMENT_STEP_COUNT}
         AND julianday('now') >= julianday(enrolled_at) + ${OFFSET_CASE}
         AND NOT EXISTS (
           SELECT 1 FROM coach_nurture_enrollments n
           WHERE n.email = e.email AND n.unsubscribed_at IS NOT NULL
         )
       ORDER BY enrolled_at ASC
       LIMIT ?`,
    )
    .bind(COACH_REENGAGEMENT_BATCH_CAP + 1)
    .all<DueRow>();

  const due = results ?? [];
  if (due.length > COACH_REENGAGEMENT_BATCH_CAP) {
    log.warn("coach_reengagement_capped", { cap: COACH_REENGAGEMENT_BATCH_CAP });
  }
  const batch = due.slice(0, COACH_REENGAGEMENT_BATCH_CAP);

  let sent = 0;
  for (const row of batch) {
    const step = row.last_step_sent + 1;
    try {
      // Send-time gate against compound-core (see module doc for the matrix).
      const gate = await env.DB_CORE
        .prepare(
          `SELECT cp.application_status,
                  p.deletion_scheduled_at,
                  COALESCE(np.product_updates_enabled, 1) AS product_updates_enabled,
                  EXISTS (
                    SELECT 1 FROM coach_subscriptions cs WHERE cs.coach_id = cp.id
                  ) AS has_subscription
           FROM coach_profiles cp
           JOIN profiles p ON p.id = cp.id
           LEFT JOIN notification_preferences np ON np.user_id = cp.id
           WHERE cp.id = ? LIMIT 1`,
        )
        .bind(row.user_id)
        .first<CoreGateRow>();

      if (!gate || gate.has_subscription || gate.application_status === "rejected" || gate.deletion_scheduled_at) {
        // Converted / rejected / account gone — the sequence is over for good.
        await stampTerminal(env.DB_AUDIT, row.id, "completed_at");
        continue;
      }
      if (!gate.product_updates_enabled) {
        // General marketing opt-out — honor it as a permanent unsubscribe.
        await stampTerminal(env.DB_AUDIT, row.id, "unsubscribed_at");
        continue;
      }
      if (gate.application_status !== "approved") {
        // Still pending review — WE are the blocker, not them. Defer: no
        // send, no advance; the row stays due and re-checks tomorrow.
        continue;
      }

      await env.EMAIL_QUEUE.send({
        type:       "coach_reengagement",
        email:      row.email,
        firstName:  row.first_name ?? undefined,
        step,
        unsubToken: row.unsubscribe_token,
      });

      // Advance the sequence only after the enqueue succeeded; the
      // `last_step_sent = ?` guard makes a concurrent double-run a no-op.
      const nowIso = new Date().toISOString();
      await env.DB_AUDIT
        .prepare(
          `UPDATE coach_reengagement_enrollments
           SET last_step_sent = ?,
               last_sent_at   = ?,
               completed_at   = CASE WHEN ? >= ? THEN ? ELSE completed_at END
           WHERE id = ? AND last_step_sent = ?`,
        )
        .bind(step, nowIso, step, COACH_REENGAGEMENT_STEP_COUNT, nowIso, row.id, row.last_step_sent)
        .run();
      sent++;
    } catch (err) {
      // Per-applicant isolation — one failure never aborts the batch. The row
      // was NOT advanced, so tomorrow's run retries this applicant's same step.
      log.error("coach_reengagement_applicant_failed", { enrollmentId: row.id, step, err });
    }
  }

  log.info("coach_reengagement_complete", { due: due.length, sent });
}
