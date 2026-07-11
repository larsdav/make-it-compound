/**
 * Coach re-engagement drip enrollment state (marketing-plan Track A2:
 * coaches who applied at /coaches/apply but never picked a paid plan).
 *
 * A coach application submit (lib/coach/applications.ts →
 * submitCoachApplication) enrolls the applicant into the 3-email
 * re-engagement sequence (outreach/templates/reengagement-sequence.md —
 * day 3/10/21 after application). Enrollment rows live in
 * `coach_reengagement_enrollments` on **compound-audit** (migration 0135),
 * next to coach_nurture_enrollments and the rest of the email-pipeline
 * state. Unlike toolkit leads, applicants ARE app users (the apply flow
 * creates the account), so the row also carries `user_id` — the daily cron
 * (src/workers/cron/coach-reengagement.ts) uses it to check compound-core
 * at each send time: a coach_subscriptions row (they picked a plan), a
 * rejected application, or a scheduled deletion ends the sequence.
 *
 * Deliberately dependency-free (takes an explicit D1Database) so BOTH the
 * main worker (the apply-flow enrollment write + the /unsubscribe channel)
 * and the raw consumer worker (the daily drip cron, which has no
 * getCloudflareContext) can share it — same contract as
 * lib/marketing/nurture.ts.
 *
 * Invariants (mirror coach-nurture):
 *   • Enrollment is idempotent and NEVER restarts a sequence — re-application
 *     by an existing applicant (active, unsubscribed, or completed) is a
 *     no-op (`ON CONFLICT(email) DO NOTHING`).
 *   • Unsubscribe stamps `unsubscribed_at` once (COALESCE keeps the first
 *     timestamp) and is honored by the cron's selection, permanently.
 *   • The unsubscribe token is a stored 48-hex random token — the SAME
 *     format/pattern as profiles.unsubscribe_token (`/unsubscribe`'s
 *     TOKEN_REGEX) — minted here on the main worker so the consumer worker
 *     never needs a signing secret to build the link.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { newNurtureUnsubscribeToken } from "@/lib/marketing/nurture";

/** Total steps in the sequence. `last_step_sent` = this ⇒ completed. */
export const COACH_REENGAGEMENT_STEP_COUNT = 3;

/**
 * Day offsets from `enrolled_at` (= application submit) at which each step
 * becomes due: step N is due once `now >= enrolled_at + OFFSETS[N-1]` days.
 * The cron advances one step per daily run, so a long-deferred applicant
 * (e.g. approved late) catches up one email per day rather than getting a
 * burst.
 */
export const COACH_REENGAGEMENT_STEP_OFFSET_DAYS = [3, 10, 21] as const;

export type ReengagementEnrollResult = "enrolled" | "already_enrolled";

/**
 * Idempotent enrollment upsert. A brand-new applicant email gets a fresh row
 * (last_step_sent = 0 → step 1 goes out once due on a daily cron run); any
 * existing row — including an unsubscribed or completed one — is left
 * completely untouched, so re-application never re-enrolls or resets a
 * sequence.
 *
 * Callers treat this as BEST-EFFORT (the apply flow must never fail the
 * application over drip bookkeeping) — wrap in try/catch at the call site.
 */
export async function enrollCoachReengagement(
  db: D1Database,
  input: { userId: string; email: string; firstName?: string | null },
): Promise<ReengagementEnrollResult> {
  const email = input.email.trim().toLowerCase();
  const firstName = input.firstName?.trim() || null;
  const res = await db
    .prepare(
      `INSERT INTO coach_reengagement_enrollments
         (id, user_id, email, first_name, unsubscribe_token, enrolled_at, last_step_sent)
       VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(email) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      input.userId,
      email,
      firstName,
      newNurtureUnsubscribeToken(),
      new Date().toISOString(),
    )
    .run();
  return (res.meta?.changes ?? 0) > 0 ? "enrolled" : "already_enrolled";
}

/**
 * Resolve an unsubscribe token and stamp `unsubscribed_at` (first timestamp
 * wins — repeat clicks are no-ops). Returns the applicant's email when the
 * token matched, or null for an unknown token — the /unsubscribe route
 * renders the SAME confirmation either way (anti-enumeration, matching the
 * profiles + coach_nurture paths).
 */
export async function unsubscribeCoachReengagementByToken(
  db: D1Database,
  token: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id, email FROM coach_reengagement_enrollments
       WHERE unsubscribe_token = ? LIMIT 1`,
    )
    .bind(token)
    .first<{ id: string; email: string }>();
  if (!row) return null;

  await db
    .prepare(
      `UPDATE coach_reengagement_enrollments
       SET unsubscribed_at = COALESCE(unsubscribed_at, ?)
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), row.id)
    .run();
  return row.email;
}
