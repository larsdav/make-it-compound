/**
 * Coach application flow â€” public /coaches/apply â†’ admin review â†’ role assignment.
 *
 * Supabase Auth still owns user creation (we keep magic-link auth); D1 owns
 * the application + role records.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { getEnvAsync } from "@/lib/cf-context";
import type { CoachApplicationStatus } from "@/lib/types/db";

export interface CoachApplicationInput {
  email: string;
  fullName: string;
  website: string | null;
  background: string;
  motivation: string;
  existingClientCount: number;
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
    const { data: invite, error: inviteErr } = await admin.auth.admin.inviteUserByEmail(input.email, {
      data: { full_name: input.fullName, application_source: "coach_apply" },
    });
    if (inviteErr) {
      const msg = inviteErr.message.toLowerCase();
      if (msg.includes("already") && msg.includes("registered")) {
        return { ok: false, error: "An account already exists for that email. Sign in to reapply." };
      }
      return { ok: false, error: `Invite failed: ${inviteErr.message}` };
    }
    userId = invite.user?.id ?? null;
  }
  if (!userId) return { ok: false, error: "Could not resolve user id" };

  // 2. Upsert profile with applicant's name (D1).
  await env.DB_CORE
    .prepare(
      `INSERT INTO profiles (id, full_name, role)
       VALUES (?, ?, 'customer')
       ON CONFLICT(id) DO UPDATE SET
         full_name = excluded.full_name,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(userId, input.fullName)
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
): Promise<{ ok: boolean; connectionCode?: string; error?: string }> {
  const env = await getEnvAsync();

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
           WHERE id = ?`,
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
): Promise<{ ok: boolean; error?: string }> {
  const env = await getEnvAsync();
  try {
    await env.DB_CORE
      .prepare(
        `UPDATE coach_profiles SET
           application_status = 'rejected',
           rejected_at        = ?,
           rejection_reason   = ?,
           updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(new Date().toISOString(), reason, applicantId)
      .run();
    return { ok: true };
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

  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateCandidate();
    try {
      await env.DB_CORE
        .prepare("UPDATE profiles SET coach_connection_code = ? WHERE id = ?")
        .bind(candidate, userId)
        .run();
      return candidate;
    } catch {
      /* unique-constraint collision â€” retry */
    }
  }
  return generateCandidate();
}
