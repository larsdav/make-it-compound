/**
 * Coach application flow — public /coaches/apply → admin review → role assignment.
 *
 * Supabase Auth still owns user creation (we keep magic-link auth); D1 owns
 * the application + role records.
 */

import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import type { CoachApplicationStatus } from "@/lib/types/db";

export interface CoachApplicationInput {
  email: string;
  fullName: string;
  website: string | null;
  background: string;
  motivation: string;
  existingClientCount: number;
  /** Legal acceptance — recorded onto profiles + audit_log by the caller. */
  acceptance: {
    termsVersion:          string;
    privacyVersion:        string;
    coachAgreementVersion: string;
    /** ISO-8601 timestamp of consent. The caller is the authoritative clock. */
    acceptedAt:            string;
  };
}

export interface ApplicationResult {
  ok: boolean;
  userId?: string;
  alreadyExists?: boolean;
  applicationStatus?: CoachApplicationStatus;
  error?: string;
}

export async function submitCoachApplication(
  input: CoachApplicationInput,
): Promise<ApplicationResult> {
  const admin = createAdminClient();
  const env = await getEnvAsync();

  // 1. Find-or-create the auth user via Supabase Auth (unchanged).
  const wantedEmail = input.email.toLowerCase();
  let userId: string | null = null;
  let alreadyExists = false;

  const MAX_PAGES = 10;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000, page });
    if (listErr || !data) break;
    const match = data.users.find((u) => u.email?.toLowerCase() === wantedEmail);
    if (match) {
      userId = match.id;
      alreadyExists = true;
      break;
    }
    if (data.users.length < 1000) break;
  }

  if (!userId) {
    // Don't use `inviteUserByEmail` here — it sends Supabase's stock
    // "you've been invited" email containing a magic-link that signs
    // the recipient in immediately. Coach applicants should NOT have a
    // session until they're approved, and the user-facing flow is the
    // custom "application received" email (sendCoachApplicationReceivedEmail
    // below). createUser with email_confirm=true creates the row without
    // sending anything; the user will sign in via the magic link in the
    // approval email when their application is accepted.
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email:         input.email,
      email_confirm: true,
      user_metadata: { full_name: input.fullName, application_source: "coach_apply" },
    });
    if (createErr) {
      const msg = createErr.message.toLowerCase();
      if (msg.includes("already") && (msg.includes("registered") || msg.includes("exists"))) {
        return { ok: false, error: "An account already exists for that email. Sign in to reapply." };
      }
      return { ok: false, error: `Could not create account: ${createErr.message}` };
    }
    userId = created.user?.id ?? null;
  }
  if (!userId) return { ok: false, error: "Could not resolve user id" };

  // 2. Upsert profile with applicant's name AND legal acceptance (D1).
  // Acceptance columns are written here so the same row that proves the
  // user signed up also proves what they accepted and when. The
  // corresponding audit_log entries are written by the caller.
  await env.DB_CORE
    .prepare(
      `INSERT INTO profiles (
         id, full_name, role,
         terms_accepted_at, terms_version,
         privacy_accepted_at, privacy_version,
         coach_agreement_accepted_at, coach_agreement_version
       )
       VALUES (?, ?, 'customer', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         full_name                   = excluded.full_name,
         terms_accepted_at           = excluded.terms_accepted_at,
         terms_version               = excluded.terms_version,
         privacy_accepted_at         = excluded.privacy_accepted_at,
         privacy_version             = excluded.privacy_version,
         coach_agreement_accepted_at = excluded.coach_agreement_accepted_at,
         coach_agreement_version     = excluded.coach_agreement_version,
         updated_at                  = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      userId,
      input.fullName,
      input.acceptance.acceptedAt,
      input.acceptance.termsVersion,
      input.acceptance.acceptedAt,
      input.acceptance.privacyVersion,
      input.acceptance.acceptedAt,
      input.acceptance.coachAgreementVersion,
    )
    .run();

  // 3. Idempotent coach_profiles record.
  const applicationData = JSON.stringify({
    website: input.website,
    background: input.background,
    motivation: input.motivation,
    existing_client_count: input.existingClientCount,
    submitted_at: new Date().toISOString(),
  });

  const existing = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ application_status: CoachApplicationStatus }>();

  if (existing) {
    if (existing.application_status === "approved") {
      return { ok: true, userId, alreadyExists, applicationStatus: "approved" };
    }
    await env.DB_CORE
      .prepare(
        `UPDATE coach_profiles SET
           display_name       = ?,
           application_status = 'pending',
           application_data   = ?,
           rejection_reason   = NULL,
           rejected_at        = NULL,
           updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(input.fullName, applicationData, userId)
      .run();
    return { ok: true, userId, alreadyExists, applicationStatus: "pending" };
  }

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_profiles
           (id, display_name, application_status, application_data, website)
         VALUES (?, ?, 'pending', ?, ?)`,
      )
      .bind(userId, input.fullName, applicationData, input.website)
      .run();
  } catch (err) {
    return { ok: false, error: `Application insert failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true, userId, alreadyExists, applicationStatus: "pending" };
}

export async function approveCoachApplication(
  applicantId: string,
  approvedById: string,
): Promise<{ ok: boolean; connectionCode?: string; alreadyApproved?: boolean; error?: string }> {
  const env = await getEnvAsync();

  // Idempotency: if the row is already approved, return the existing
  // connection code and skip the DB write + email + audit. Mirrors the
  // rejectCoachApplication pattern. Prevents double-submit / refresh-
  // resubmit from generating a fresh code + welcome email each time.
  const existing = await env.DB_CORE
    .prepare(
      "SELECT application_status, connection_code FROM coach_profiles WHERE id = ? LIMIT 1",
    )
    .bind(applicantId)
    .first<{ application_status: string; connection_code: string | null }>();
  if (existing?.application_status === "approved" && existing.connection_code) {
    return { ok: true, connectionCode: existing.connection_code, alreadyApproved: true };
  }

  const code = await ensureConnectionCode(applicantId);
  const now = new Date().toISOString();

  try {
    await env.DB_CORE.batch([
      env.DB_CORE
        .prepare(
          `UPDATE coach_profiles SET
             application_status = 'approved',
             approved_at        = ?,
             approved_by        = ?,
             connection_code    = ?,
             rejection_reason   = NULL,
             rejected_at        = NULL,
             updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND application_status != 'approved'`,
        )
        .bind(now, approvedById, code, applicantId),
      env.DB_CORE
        .prepare(
          `UPDATE profiles SET
             role                  = 'coach',
             coach_connection_code = ?,
             updated_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ?`,
        )
        .bind(code, applicantId),
    ]);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "approve failed" };
  }

  return { ok: true, connectionCode: code };
}

export async function rejectCoachApplication(
  applicantId: string,
  reason: string,
): Promise<{ ok: boolean; error?: string; alreadyRejected?: boolean }> {
  const env = await getEnvAsync();
  try {
    // Conditional UPDATE — only flips the row when it isn't already
    // rejected. The {changes} field on the result tells us whether the
    // row transitioned. This makes the action idempotent: a double-
    // submit (rapid clicks, browser resubmit-on-refresh, dev hot
    // reload firing the action twice) produces one email + one audit
    // entry, not two.
    const update = await env.DB_CORE
      .prepare(
        `UPDATE coach_profiles SET
           application_status = 'rejected',
           rejected_at        = ?,
           rejection_reason   = ?,
           updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND application_status != 'rejected'`,
      )
      .bind(new Date().toISOString(), reason, applicantId)
      .run();
    const changes = (update.meta as { changes?: number } | undefined)?.changes ?? 0;
    return changes > 0 ? { ok: true } : { ok: true, alreadyRejected: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "reject failed" };
  }
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function generateCandidate(): string {
  let code = "MIC-";
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

async function ensureConnectionCode(userId: string): Promise<string> {
  const env = await getEnvAsync();

  const existing = await env.DB_CORE
    .prepare("SELECT coach_connection_code FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ coach_connection_code: string | null }>();
  if (existing?.coach_connection_code) return existing.coach_connection_code;

  // 30-bit code space (6 chars × 30-char alphabet) → ~10^9 combos. A
  // collision needs to hit an existing row's UNIQUE constraint. We try
  // up to 8 times, which is overkill for the actual collision rate but
  // bounded so a code-space exhaustion failure mode is detectable.
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateCandidate();
    try {
      await env.DB_CORE
        .prepare("UPDATE profiles SET coach_connection_code = ? WHERE id = ?")
        .bind(candidate, userId)
        .run();
      return candidate;
    } catch {
      /* unique-constraint collision — retry */
    }
  }
  // Eight collisions in a row is so unlikely it almost certainly indicates
  // exhaustion or a system bug. Throw rather than returning an unvalidated
  // candidate that will trip the UNIQUE constraint in the caller's batch
  // with a generic "approve failed" message.
  throw new Error(
    "Could not generate a unique coach connection code after 8 attempts. " +
      "Investigate code-space exhaustion or DB connectivity.",
  );
}
