/**
 * Coach-nurture drip enrollment state (coach-toolkit leads).
 *
 * A lead who opts in on /coaches/toolkit (POST /api/subscribe with
 * signupSource="coach-toolkit") is enrolled into the 5-email nurture
 * sequence (outreach/templates/nurture-sequence.md — day 0/3/7/14/21).
 * Enrollment rows live in `coach_nurture_enrollments` on **compound-audit**
 * (migration 0125), next to the rest of the email-pipeline state
 * (email_events, email_send_counters) — leads are NOT app users, so there is
 * no profiles row to hang this off.
 *
 * Deliberately dependency-free (takes an explicit D1Database) so BOTH the
 * main worker (the /api/subscribe enrollment write + the /unsubscribe
 * channel) and the raw consumer worker (the daily drip cron, which has no
 * getCloudflareContext) can share it.
 *
 * Invariants:
 *   • Enrollment is idempotent and NEVER restarts a sequence — re-signup of
 *     an existing lead (active, unsubscribed, or completed) is a no-op
 *     (`ON CONFLICT(email) DO NOTHING`).
 *   • Unsubscribe stamps `unsubscribed_at` once (COALESCE keeps the first
 *     timestamp) and is honored by the cron's selection, permanently.
 *   • The unsubscribe token is a stored 48-hex random token — the SAME
 *     format/pattern as profiles.unsubscribe_token (`/unsubscribe`'s
 *     TOKEN_REGEX) — minted here on the main worker so the consumer worker
 *     never needs a signing secret to build the link.
 */

import type { D1Database } from "@cloudflare/workers-types";

/** Total steps in the sequence. `last_step_sent` = this ⇒ completed. */
export const COACH_NURTURE_STEP_COUNT = 5;

/**
 * Day offsets from `enrolled_at` at which each step becomes due:
 * step N is due once `now >= enrolled_at + OFFSETS[N-1]` days. The cron
 * advances one step per daily run, so a lead enrolled long ago catches up
 * one email per day rather than getting a burst.
 */
export const COACH_NURTURE_STEP_OFFSET_DAYS = [0, 3, 7, 14, 21] as const;

/** 48-hex random unsubscribe token (matches profiles.unsubscribe_token and
 *  /unsubscribe's `^[a-f0-9]{48}$` validation). */
export function newNurtureUnsubscribeToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type NurtureEnrollResult = "enrolled" | "already_enrolled";

/**
 * Idempotent enrollment upsert. A brand-new email gets a fresh row
 * (last_step_sent = 0 → step 1 goes out on the next daily cron run); any
 * existing row — including an unsubscribed or completed one — is left
 * completely untouched, so re-signup never re-enrolls or resets a sequence.
 *
 * Callers treat this as BEST-EFFORT (the subscribe route must never fail the
 * capture over enrollment bookkeeping) — wrap in try/catch at the call site.
 */
export async function enrollCoachNurtureLead(
  db: D1Database,
  input: { email: string; firstName?: string | null },
): Promise<NurtureEnrollResult> {
  const email = input.email.trim().toLowerCase();
  const firstName = input.firstName?.trim() || null;
  const res = await db
    .prepare(
      `INSERT INTO coach_nurture_enrollments
         (id, email, first_name, unsubscribe_token, enrolled_at, last_step_sent)
       VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT(email) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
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
 * wins — repeat clicks are no-ops). Returns the lead's email when the token
 * matched (so the caller can best-effort opt the Resend contact out), or
 * null for an unknown token — the /unsubscribe route renders the SAME
 * confirmation either way (anti-enumeration, matching the profiles path).
 */
export async function unsubscribeCoachNurtureByToken(
  db: D1Database,
  token: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id, email FROM coach_nurture_enrollments
       WHERE unsubscribe_token = ? LIMIT 1`,
    )
    .bind(token)
    .first<{ id: string; email: string }>();
  if (!row) return null;

  await db
    .prepare(
      `UPDATE coach_nurture_enrollments
       SET unsubscribed_at = COALESCE(unsubscribed_at, ?)
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), row.id)
    .run();
  return row.email;
}
