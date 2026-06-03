import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateProfileCache } from "@/lib/subscription";

export interface CoachApplicationInput {
  email:    string;
  fullName: string;
  /** Legal acceptance — recorded onto profiles + audit_log by the caller. */
  acceptance: {
    termsVersion:          string;
    privacyVersion:        string;
    coachAgreementVersion: string;
    /** ISO-8601 timestamp of consent. The caller is the authoritative clock. */
    acceptedAt:            string;
    /**
     * Request IP at the moment of consent. Persisted onto profiles (permanent)
     * in addition to audit_log (90-day window). Null when unavailable.
     */
    ip:                    string | null;
  };
}

export interface ApplicationResult {
  ok: boolean;
  userId?: string;
  alreadyExists?: boolean;
  error?: string;
}

export async function submitCoachApplication(
  input: CoachApplicationInput,
): Promise<ApplicationResult> {
  const admin = createAdminClient();
  const env = await getEnvAsync();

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
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email:         input.email,
      email_confirm: true,
      user_metadata: { full_name: input.fullName, signup_source: "coach_signup" },
    });
    if (createErr) {
      const msg = createErr.message.toLowerCase();
      if (msg.includes("already") && (msg.includes("registered") || msg.includes("exists"))) {
        return { ok: false, error: "An account already exists for that email. Sign in to continue." };
      }
      return { ok: false, error: `Could not create account: ${createErr.message}` };
    }
    userId = created.user?.id ?? null;
  }
  if (!userId) return { ok: false, error: "Could not resolve user id" };

  // Upsert profile with name and legal acceptance timestamps.
  await env.DB_CORE
    .prepare(
      `INSERT INTO profiles (
         id, full_name, role,
         terms_accepted_at, terms_version, terms_accepted_ip,
         privacy_accepted_at, privacy_version, privacy_accepted_ip,
         coach_agreement_accepted_at, coach_agreement_version, coach_agreement_accepted_ip
       )
       VALUES (?, ?, 'customer', ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         full_name                   = excluded.full_name,
         terms_accepted_at           = excluded.terms_accepted_at,
         terms_version               = excluded.terms_version,
         terms_accepted_ip           = excluded.terms_accepted_ip,
         privacy_accepted_at         = excluded.privacy_accepted_at,
         privacy_version             = excluded.privacy_version,
         privacy_accepted_ip         = excluded.privacy_accepted_ip,
         coach_agreement_accepted_at = excluded.coach_agreement_accepted_at,
         coach_agreement_version     = excluded.coach_agreement_version,
         coach_agreement_accepted_ip = excluded.coach_agreement_accepted_ip,
         updated_at                  = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      userId,
      input.fullName,
      input.acceptance.acceptedAt,
      input.acceptance.termsVersion,
      input.acceptance.ip,
      input.acceptance.acceptedAt,
      input.acceptance.privacyVersion,
      input.acceptance.ip,
      input.acceptance.acceptedAt,
      input.acceptance.coachAgreementVersion,
      input.acceptance.ip,
    )
    .run();

  // Idempotent coach_profiles record — insert directly as approved so the
  // subsequent approveCoachApplication call just fills in the connection code.
  const existing = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ application_status: string }>();

  if (existing) {
    return { ok: true, userId, alreadyExists };
  }

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_profiles (id, display_name, application_status, email)
         VALUES (?, ?, 'approved', ?)`,
      )
      .bind(userId, input.fullName, input.email.toLowerCase())
      .run();
  } catch (err) {
    return { ok: false, error: `Account insert failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: true, userId, alreadyExists };
}

export async function approveCoachApplication(
  applicantId: string,
  approvedById: string,
): Promise<{ ok: boolean; connectionCode?: string; alreadyApproved?: boolean; error?: string }> {
  const env = await getEnvAsync();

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

  // role just flipped to 'coach' — bust the cached profile so the middleware
  // coach-route gate stops 404ing the new coach within 30s.
  await invalidateProfileCache(env.KV_CACHE, applicantId);

  return { ok: true, connectionCode: code };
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
  throw new Error(
    "Could not generate a unique coach connection code after 8 attempts. " +
      "Investigate code-space exhaustion or DB connectivity.",
  );
}

