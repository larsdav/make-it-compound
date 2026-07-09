/**
 * Coach-lead nurture drip (5 emails over ~3 weeks — see
 * outreach/templates/nurture-sequence.md; enrollment model in
 * lib/marketing/nurture.ts + migration 0125).
 *
 * Runs daily from the 09:00 UTC dispatcher (queue-consumer.ts). Selects
 * `coach_nurture_enrollments` rows (compound-audit) whose NEXT step is due —
 * `now >= enrolled_at + [0,3,7,14,21][last_step_sent]` days, not
 * unsubscribed, not completed — and enqueues one `type:"coach_nurture"`
 * message per lead onto EMAIL_QUEUE. Delivery then flows through the
 * standard sendQueuedEmail Resend path, inheriting suppressOutboundMessaging
 * (deployed dev never mails real leads), bounce suppression, the Resend
 * plan-limit gate, the per-recipient daily cap, and the provider-agnostic KV
 * send-idempotency marker (`email_sent:coach_nurture:<email>:<step>`).
 * These are Resend-only sends — deliberately NOT in MARKETING_TYPES, so they
 * never route via the Cloudflare Email Sending split.
 *
 * Progression is stamped by THIS producer after a successful enqueue
 * (mirrors winback/trial writing their notification_log dedup at enqueue):
 * `last_step_sent`/`last_sent_at` advance exactly one step per run, and step
 * 5 stamps `completed_at` (terminal). The UPDATE is guarded on the row still
 * holding the step we read (`AND last_step_sent = ?`) so a concurrent run
 * can't double-advance; the queue's KV idempotency covers delivery retries.
 * A missed cron day never skips a step — "due" is >=, not an exact-date
 * window — the sequence just stretches (one email per day max per lead).
 *
 * Bounded per invocation: BATCH_CAP leads per run (repo cron rule); overflow
 * logs `coach_nurture_capped` and is picked up tomorrow.
 */

import type { D1Database, Queue } from "@cloudflare/workers-types";
import {
  COACH_NURTURE_STEP_COUNT,
  COACH_NURTURE_STEP_OFFSET_DAYS,
} from "@/lib/marketing/nurture";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.coach-nurture" });

export interface CoachNurtureCronEnv {
  DB_AUDIT:    D1Database;
  EMAIL_QUEUE: Queue<unknown>;
}

/** Max leads advanced per daily run (bounded-cron rule; overflow waits a day). */
export const COACH_NURTURE_BATCH_CAP = 200;

interface DueRow {
  id:                string;
  email:             string;
  first_name:        string | null;
  unsubscribe_token: string;
  last_step_sent:    number;
}

/** `CASE last_step_sent WHEN 0 THEN 0 WHEN 1 THEN 3 …` — due-day offset for
 *  the NEXT step, built from the single source of truth in lib/marketing. */
const OFFSET_CASE =
  `CASE last_step_sent ${COACH_NURTURE_STEP_OFFSET_DAYS
    .map((days, i) => `WHEN ${i} THEN ${days}`)
    .join(" ")} END`;

export async function runCoachNurtureCron(env: CoachNurtureCronEnv): Promise<void> {
  // Fetch one extra row so we can tell "exactly at cap" from "capped".
  const { results } = await env.DB_AUDIT
    .prepare(
      `SELECT id, email, first_name, unsubscribe_token, last_step_sent
       FROM coach_nurture_enrollments
       WHERE unsubscribed_at IS NULL
         AND completed_at IS NULL
         AND last_step_sent < ${COACH_NURTURE_STEP_COUNT}
         AND julianday('now') >= julianday(enrolled_at) + ${OFFSET_CASE}
       ORDER BY enrolled_at ASC
       LIMIT ?`,
    )
    .bind(COACH_NURTURE_BATCH_CAP + 1)
    .all<DueRow>();

  const due = results ?? [];
  if (due.length > COACH_NURTURE_BATCH_CAP) {
    log.warn("coach_nurture_capped", { cap: COACH_NURTURE_BATCH_CAP });
  }
  const batch = due.slice(0, COACH_NURTURE_BATCH_CAP);

  let sent = 0;
  for (const row of batch) {
    const step = row.last_step_sent + 1;
    try {
      await env.EMAIL_QUEUE.send({
        type:       "coach_nurture",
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
          `UPDATE coach_nurture_enrollments
           SET last_step_sent = ?,
               last_sent_at   = ?,
               completed_at   = CASE WHEN ? >= ? THEN ? ELSE completed_at END
           WHERE id = ? AND last_step_sent = ?`,
        )
        .bind(step, nowIso, step, COACH_NURTURE_STEP_COUNT, nowIso, row.id, row.last_step_sent)
        .run();
      sent++;
    } catch (err) {
      // Per-lead isolation — one failure never aborts the batch. The row was
      // NOT advanced, so tomorrow's run retries this lead's same step.
      log.error("coach_nurture_lead_failed", { enrollmentId: row.id, step, err });
    }
  }

  log.info("coach_nurture_complete", { due: due.length, sent });
}
