import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateProfileCache } from "@/lib/subscription";
import { invalidateCoachDirectoryCache } from "@/lib/coach/directory-cache";
import { track } from "@/lib/analytics/track";
import { ensureCoachOnboardingProgress } from "@/lib/coach/onboarding";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import { COACH_ERRORS } from "@/lib/errors/messages";
import { signupsEnabled, SIGNUPS_CLOSED_MESSAGE } from "@/lib/signups";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.applications" });

export interface CoachApplicationInput {
  email:    string;
  fullName: string;
  /**
   * Free-text answer to "How do you currently help people with money?"
   * Min 20 chars, max 1000 chars — enforced at the server-action layer.
   * Stored on coach_profiles.practice_description for admin review.
   */
  practiceDescription: string;
  /**
   * Optional methodology answers from /coaches/apply. Null = "Not sure yet" /
   * unanswered — never blocks the application. On approval these seed
   * coach_settings (specs/budget-methods.md).
   */
  preferredBudgetMethod: BudgetMethod | null;
  preferredAllowClientChoice: boolean | null;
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
    /** Request User-Agent at consent (truncated). Null when unavailable. */
    ua:                    string | null;
    /** SHA-256 of the exact document source accepted (lib/legal/content.ts). */
    termsContentHash:          string;
    privacyContentHash:        string;
    coachAgreementContentHash: string;
  };
}

export interface ApplicationResult {
  ok: boolean;
  userId?: string;
  /** Existing row found — returns its current status so the caller can respond accordingly. */
  alreadyExists?: boolean;
  existingStatus?: string;
  error?: string;
}

export async function submitCoachApplication(
  input: CoachApplicationInput,
): Promise<ApplicationResult> {
  // Pre-launch backstop: never create a coach account while signups are closed,
  // even if a future caller bypasses the server-action guard.
  if (!signupsEnabled()) return { ok: false, error: SIGNUPS_CLOSED_MESSAGE };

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
      log.error("apply_create_user_failed", { err: createErr.message });
      return { ok: false, error: COACH_ERRORS.applySaveFailed };
    }
    userId = created.user?.id ?? null;
  }
  if (!userId) return { ok: false, error: "Could not resolve user id" };

  // Upsert profile with name and legal acceptance timestamps.
  await env.DB_CORE
    .prepare(
      `INSERT INTO profiles (
         id, full_name, email, role,
         terms_accepted_at, terms_version, terms_accepted_ip, terms_accepted_ua, terms_content_hash,
         privacy_accepted_at, privacy_version, privacy_accepted_ip, privacy_accepted_ua, privacy_content_hash,
         coach_agreement_accepted_at, coach_agreement_version, coach_agreement_accepted_ip, coach_agreement_accepted_ua, coach_agreement_content_hash
       )
       VALUES (?, ?, ?, 'customer', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         full_name                    = excluded.full_name,
         email                        = excluded.email,
         terms_accepted_at            = excluded.terms_accepted_at,
         terms_version                = excluded.terms_version,
         terms_accepted_ip            = excluded.terms_accepted_ip,
         terms_accepted_ua            = excluded.terms_accepted_ua,
         terms_content_hash           = excluded.terms_content_hash,
         privacy_accepted_at          = excluded.privacy_accepted_at,
         privacy_version              = excluded.privacy_version,
         privacy_accepted_ip          = excluded.privacy_accepted_ip,
         privacy_accepted_ua          = excluded.privacy_accepted_ua,
         privacy_content_hash         = excluded.privacy_content_hash,
         coach_agreement_accepted_at  = excluded.coach_agreement_accepted_at,
         coach_agreement_version      = excluded.coach_agreement_version,
         coach_agreement_accepted_ip  = excluded.coach_agreement_accepted_ip,
         coach_agreement_accepted_ua  = excluded.coach_agreement_accepted_ua,
         coach_agreement_content_hash = excluded.coach_agreement_content_hash,
         updated_at                   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      userId,
      input.fullName,
      wantedEmail,
      input.acceptance.acceptedAt,
      input.acceptance.termsVersion,
      input.acceptance.ip,
      input.acceptance.ua,
      input.acceptance.termsContentHash,
      input.acceptance.acceptedAt,
      input.acceptance.privacyVersion,
      input.acceptance.ip,
      input.acceptance.ua,
      input.acceptance.privacyContentHash,
      input.acceptance.acceptedAt,
      input.acceptance.coachAgreementVersion,
      input.acceptance.ip,
      input.acceptance.ua,
      input.acceptance.coachAgreementContentHash,
    )
    .run();

  // The ON CONFLICT overwrites full_name (a cached profile column) for an
  // existing consumer applying as a coach — bust the profile cache.
  await invalidateProfileCache(env.KV_CACHE, userId);

  // Check for an existing coach_profiles row and return its status so the
  // server action can show the right message ("under review" vs "rejected").
  const existing = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ application_status: string }>();

  if (existing) {
    return { ok: true, userId, alreadyExists, existingStatus: existing.application_status };
  }

  const submittedAt = new Date().toISOString();
  const applicationData = JSON.stringify({
    practiceDescription: input.practiceDescription,
    preferredBudgetMethod: input.preferredBudgetMethod,
    preferredAllowClientChoice: input.preferredAllowClientChoice,
    submittedAt,
  });

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_profiles (
           id, display_name, email,
           application_status, application_data,
           practice_description, submitted_at,
           preferred_budget_method, preferred_allow_client_choice
         )
         VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
      )
      .bind(
        userId,
        input.fullName,
        wantedEmail,
        applicationData,
        input.practiceDescription,
        submittedAt,
        input.preferredBudgetMethod,
        input.preferredAllowClientChoice === null ? null : input.preferredAllowClientChoice ? 1 : 0,
      )
      .run();
  } catch (err) {
    log.error("apply_profile_insert_failed", { userId, err });
    return { ok: false, error: COACH_ERRORS.applySaveFailed };
  }
  track(env, "coach_applied", { userId, coachId: userId });

  // Track A2: enroll the fresh applicant in the day-3/10/21 re-engagement
  // drip (coach_reengagement_enrollments on compound-audit; the consumer
  // worker's daily cron only ever sends while no coach_subscriptions row
  // exists). BEST-EFFORT and idempotent — drip bookkeeping must never fail
  // the application, and re-application never re-enrolls (see
  // lib/marketing/reengagement.ts).
  try {
    const { enrollCoachReengagement } = await import("@/lib/marketing/reengagement");
    await enrollCoachReengagement(env.DB_AUDIT, {
      userId,
      email: wantedEmail,
      firstName: input.fullName.trim().split(/\s+/)[0] ?? null,
    });
  } catch (err) {
    log.warn("apply_reengagement_enroll_failed", { userId, err });
  }

  return { ok: true, userId, alreadyExists };
}

export async function approveCoachApplication(
  applicantId: string,
  approvedById: string,
): Promise<{
  ok: boolean;
  connectionCode?: string;
  alreadyApproved?: boolean;
  /** The applicant's methodology answer (null = "Not sure yet"/unanswered),
   *  set on fresh approvals only — lets the approval email name their method.
   *  Note a 'custom' answer seeds a 'plan_ahead' DEFAULT (no template yet)
   *  while this still reports 'custom' so the email can say so. */
  preferredBudgetMethod?: BudgetMethod | null;
  error?: string;
}> {
  const env = await getEnvAsync();

  // Defense-in-depth: never allow self-approval. The public apply flow no
  // longer calls this with applicantId === approvedById, but guard it here
  // so any future caller can't accidentally re-introduce it.
  if (applicantId === approvedById) {
    return { ok: false, error: "Self-approval is not permitted. An admin must approve coach applications." };
  }

  const existing = await env.DB_CORE
    .prepare(
      `SELECT cp.application_status, p.coach_connection_code, p.coach_agreement_accepted_at
       FROM coach_profiles cp
       JOIN profiles p ON p.id = cp.id
       WHERE cp.id = ? LIMIT 1`,
    )
    .bind(applicantId)
    .first<{ application_status: string; coach_connection_code: string | null; coach_agreement_accepted_at: string | null }>();
  if (existing?.application_status === "approved" && existing.coach_connection_code) {
    return { ok: true, connectionCode: existing.coach_connection_code, alreadyApproved: true };
  }

  // Chokepoint invariant: this is the ONLY path that flips profiles.role to
  // 'coach'. A coach gains read access to clients' financial data and accepts
  // the Coach Agreement's data-handling obligations, so we refuse to promote
  // anyone whose Coach Agreement acceptance was never recorded. The public
  // apply flow (submitCoachApplyForm → submitCoachApplication) writes
  // coach_agreement_accepted_at immediately before calling this, so the happy
  // path is unaffected; this guard protects any future caller (e.g. an admin
  // "promote to coach" action) from silently creating an un-consented coach.
  // Legacy already-approved coaches are returned above before this check, so
  // they are never blocked by it.
  if (!existing?.coach_agreement_accepted_at) {
    return {
      ok: false,
      error:
        "Coach Agreement acceptance is not on file for this user. They must accept the " +
        "Coach Agreement (via the coach signup form) before being approved as a coach.",
    };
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
             rejection_reason   = NULL,
             rejected_at        = NULL,
             updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND application_status != 'approved'`,
        )
        .bind(now, approvedById, applicantId),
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
    log.error("approve_batch_failed", { applicantId, err });
    return { ok: false, error: COACH_ERRORS.approveFailed };
  }

  // role just flipped to 'coach' — bust the cached profile so the middleware
  // coach-route gate stops 404ing the new coach within 30s.
  await invalidateProfileCache(env.KV_CACHE, applicantId);
  // A newly approved coach can now surface in the directory — bust its shared cache.
  await invalidateCoachDirectoryCache(env);

  // NO local trial row is provisioned here. The coach trial runs entirely
  // through Paddle: an approved coach lands on /coach/onboarding (the
  // (coach)/layout gate redirects no-active-subscription coaches there) and
  // picks a plan, which starts the single COACH_TRIAL_DAYS Paddle trial
  // (card collected up front, no charge until it ends). The Paddle webhook is
  // then the sole writer of `coach_subscriptions` state — keeping the
  // single-writer invariant intact (see CLAUDE.md → Billing-provider
  // abstraction). Provisioning a second local trial here caused a double
  // trial (local + Paddle) and is deliberately removed.

  // Pre-configure methodology settings from the application answers so the
  // coach doesn't have to discover /coach/settings/methodology on their own.
  // ON CONFLICT DO NOTHING — never clobber settings a coach already saved.
  // A 'custom' preference seeds 'plan_ahead': custom can't be the default
  // before the coach publishes a template (the one remaining availability
  // gate, lib/budget-methods/availability.ts) — the onboarding checklist
  // walks them through creating it, after which they flip the default.
  const application = await env.DB_CORE
    .prepare(
      `SELECT preferred_budget_method, preferred_allow_client_choice
       FROM coach_profiles WHERE id = ? LIMIT 1`,
    )
    .bind(applicantId)
    .first<{ preferred_budget_method: string | null; preferred_allow_client_choice: number | null }>();
  const preferred = application?.preferred_budget_method as BudgetMethod | null | undefined;
  const defaultMethod: BudgetMethod = preferred && preferred !== "custom" ? preferred : "plan_ahead";
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_settings (id, coach_id, default_budget_method, allow_client_choice)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(coach_id) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), applicantId, defaultMethod, application?.preferred_allow_client_choice ?? 0)
      .run();
  } catch (err) {
    // Settings seeding is a convenience — a missing row reads as the defaults
    // (lib/budget-methods/coach-settings.ts), so approval still succeeds.
    log.error("approve_seed_settings_failed", { applicantId, err });
  }

  // Start the post-approval onboarding checklist (swallows its own errors).
  await ensureCoachOnboardingProgress(applicantId);

  track(env, "coach_approved", { userId: applicantId, coachId: applicantId });

  return { ok: true, connectionCode: code, preferredBudgetMethod: preferred ?? null };
}

export async function rejectCoachApplication(
  applicantId: string,
  rejectedById: string,
  reason: string,
): Promise<{ ok: boolean; error?: string }> {
  const env = await getEnvAsync();

  const now = new Date().toISOString();
  try {
    await env.DB_CORE
      .prepare(
        `UPDATE coach_profiles SET
           application_status = 'rejected',
           rejected_at        = ?,
           rejection_reason   = ?,
           admin_review_note  = ?,
           approved_at        = NULL,
           approved_by        = NULL,
           updated_at         = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND application_status = 'pending'`,
      )
      .bind(now, reason, reason, applicantId)
      .run();
  } catch (err) {
    log.error("reject_update_failed", { applicantId, err });
    return { ok: false, error: COACH_ERRORS.rejectFailed };
  }

  // profiles.role stays 'customer' — no KV bust needed, no role change occurred.
  void rejectedById; // recorded in audit_log by the caller
  return { ok: true };
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function generateCandidate(): string {
  const buf = crypto.getRandomValues(new Uint8Array(6));
  let code = "MIC-";
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[buf[i]! % CODE_ALPHABET.length];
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
