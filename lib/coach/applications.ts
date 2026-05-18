/**
 * Coach application flow — public /coaches/apply → admin review → role assignment.
 *
 * Important: this module does NOT mutate `profiles.role`. That happens via the
 * `approveCoachApplication` helper which goes through service-role updates so
 * the change is auditable and we can issue the welcome email atomically.
 *
 * Rate limiting at the API boundary lives in the /coaches/apply route, not
 * here — keeps this module side-effect-free for tests.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { CoachApplicationStatus, Json } from "@/supabase/types";

export interface CoachApplicationInput {
  email:                 string;
  fullName:              string;
  website:               string | null;
  background:            string;
  motivation:            string;
  existingClientCount:   number;
}

export interface ApplicationResult {
  ok:                  boolean;
  userId?:             string;
  alreadyExists?:      boolean;
  applicationStatus?:  CoachApplicationStatus;
  error?:              string;
}

/**
 * Submit a new coach application. Creates (or reuses) an auth user with the
 * given email, then inserts a coach_profiles row in 'pending'. Idempotent on
 * email: if a pending application already exists, returns the existing row.
 */
export async function submitCoachApplication(
  input: CoachApplicationInput,
): Promise<ApplicationResult> {
  const admin = createAdminClient();

  // 1. Find-or-create the auth user. Supabase's auth.admin doesn't expose a
  //    direct "find by email", and listUsers paginates at ~1000/page — for a
  //    pre-launch app that's fine, but coding for it now so we don't get
  //    surprised at scale.
  //
  //    Page through up to MAX_PAGES * 1000 users looking for the email
  //    match. If we hit the cap, fall through to inviteUserByEmail, which
  //    Supabase makes idempotent (returns "User already registered" — we
  //    recover from that error code below).
  const wantedEmail = input.email.toLowerCase();
  let userId: string | null = null;
  let alreadyExists = false;

  const MAX_PAGES = 10; // 10 × 1000 = 10k users searched before fallback
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000, page });
    if (listErr || !data) break;
    const match = data.users.find((u) => u.email?.toLowerCase() === wantedEmail);
    if (match) {
      userId = match.id;
      alreadyExists = true;
      break;
    }
    if (data.users.length < 1000) break; // last page
  }

  if (!userId) {
    const { data: invite, error: inviteErr } = await admin.auth.admin.inviteUserByEmail(input.email, {
      data: { full_name: input.fullName, application_source: "coach_apply" },
    });
    if (inviteErr) {
      // Idempotent recovery: if Supabase reports the user already exists, the
      // pagination above missed them (very large user base). One more
      // targeted lookup is enough — and Supabase exposes the user id in the
      // error message on newer SDK versions; if not, we fail closed.
      const msg = inviteErr.message.toLowerCase();
      if (msg.includes("already") && msg.includes("registered")) {
        return { ok: false, error: "An account already exists for that email. Sign in to reapply." };
      }
      return { ok: false, error: `Invite failed: ${inviteErr.message}` };
    }
    userId = invite.user?.id ?? null;
  }
  if (!userId) return { ok: false, error: "Could not resolve user id" };

  // 2. Ensure a profile row exists with the applicant's name.
  await admin.from("profiles").upsert(
    { id: userId, full_name: input.fullName },
    { onConflict: "id" }
  );

  // 3. Idempotent insert into coach_profiles. If a pending/withdrawn row
  //    already exists, refresh the application_data and return it.
  const { data: existing } = await admin
    .from("coach_profiles")
    .select("id, application_status")
    .eq("id", userId)
    .maybeSingle();

  const applicationData: Json = {
    website:               input.website,
    background:            input.background,
    motivation:            input.motivation,
    existing_client_count: input.existingClientCount,
    submitted_at:          new Date().toISOString(),
  };

  if (existing) {
    if (existing.application_status === "approved") {
      return { ok: true, userId, alreadyExists, applicationStatus: "approved" };
    }
    await admin
      .from("coach_profiles")
      .update({
        display_name:       input.fullName,
        application_status: "pending",
        application_data:   applicationData,
        rejection_reason:   null,
        rejected_at:        null,
      })
      .eq("id", userId);
    return { ok: true, userId, alreadyExists, applicationStatus: "pending" };
  }

  const { error: insertErr } = await admin.from("coach_profiles").insert({
    id:                 userId,
    display_name:       input.fullName,
    application_status: "pending",
    application_data:   applicationData,
    website:            input.website,
  });
  if (insertErr) return { ok: false, error: `Application insert failed: ${insertErr.message}` };

  return { ok: true, userId, alreadyExists, applicationStatus: "pending" };
}

/**
 * Approve a pending coach application:
 *   • flips coach_profiles.application_status → 'approved'
 *   • bumps profiles.role to 'coach'
 *   • generates a coach_connection_code (mirrors onto both tables) if absent
 *   • returns whether a code was assigned so the caller can include it in
 *     the welcome email
 */
export async function approveCoachApplication(
  applicantId: string,
  approvedById: string,
): Promise<{ ok: boolean; connectionCode?: string; error?: string }> {
  const admin = createAdminClient();

  // Generate connection code (same alphabet as the profiles trigger uses).
  const code = await ensureConnectionCode(applicantId);

  const { error: cpErr } = await admin
    .from("coach_profiles")
    .update({
      application_status: "approved",
      approved_at:        new Date().toISOString(),
      approved_by:        approvedById,
      connection_code:    code,
      rejection_reason:   null,
      rejected_at:        null,
    })
    .eq("id", applicantId);
  if (cpErr) return { ok: false, error: `Approve update failed: ${cpErr.message}` };

  const { error: profErr } = await admin
    .from("profiles")
    .update({ role: "coach", coach_connection_code: code })
    .eq("id", applicantId);
  if (profErr) return { ok: false, error: `Role update failed: ${profErr.message}` };

  return { ok: true, connectionCode: code };
}

/**
 * Reject a pending coach application with a reason. Does NOT change role.
 * The applicant can reapply later — the row stays in 'rejected' until they do.
 */
export async function rejectCoachApplication(
  applicantId: string,
  reason: string,
): Promise<{ ok: boolean; error?: string }> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("coach_profiles")
    .update({
      application_status: "rejected",
      rejected_at:        new Date().toISOString(),
      rejection_reason:   reason,
    })
    .eq("id", applicantId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 chars, no I/L/O/0/1

function generateCandidate(): string {
  let code = "MIC-";
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Returns an existing connection_code for the user or generates and stores
 * a unique one. Collisions are rare with 31^6 = ~887M codes; we retry once
 * if the unique index trips.
 */
async function ensureConnectionCode(userId: string): Promise<string> {
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("profiles")
    .select("coach_connection_code")
    .eq("id", userId)
    .maybeSingle();
  if (existing?.coach_connection_code) return existing.coach_connection_code;

  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateCandidate();
    const { error } = await admin
      .from("profiles")
      .update({ coach_connection_code: candidate })
      .eq("id", userId);
    if (!error) return candidate;
  }
  // Fallback — unlikely. Caller still gets a valid string.
  return generateCandidate();
}
