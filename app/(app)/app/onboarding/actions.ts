"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { toUserMessage } from "@/lib/errors";
import { validateInput } from "@/lib/validate";
import {
  setOnboardingStepSchema,
  onboardingAnswersSchema,
  ONBOARDING_TOTAL_STEPS,
  type OnboardingAnswers,
} from "@/schemas/domain/lifecycle";
import { TERMS_VERSION, PRIVACY_VERSION } from "@/lib/legal/versions";
import { TERMS_CONTENT_HASH, PRIVACY_CONTENT_HASH } from "@/lib/legal/content";

/**
 * Onboarding state lives on the profiles row so a user who drops off
 * mid-wizard resumes on the same step from any device. Each transition
 * records an audit_log entry — that gives us per-step completion analytics
 * without a separate events table.
 */

async function requireUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();
  return { supabase, user, db: env.DB_CORE };
}

/**
 * Persist the user's onboarding step. Idempotent — calling with the same
 * step twice is a no-op. Going backwards is allowed (user clicked Back).
 */
export async function setOnboardingStep(input: { step: number }) {
  const parsed = validateInput(input, setOnboardingStepSchema);
  if (!parsed.ok) return { error: parsed.error };

  const { user, db } = await requireUser();
  const { step } = parsed.data;

  const existing = await db
    .prepare("SELECT onboarding_step, onboarding_completed_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ onboarding_step: number; onboarding_completed_at: string | null }>();

  // Skip the write if already at this step AND not retreating from completed.
  if (existing?.onboarding_step === step && !existing.onboarding_completed_at) {
    return {};
  }

  try {
    await db
      .prepare(
        "UPDATE profiles SET onboarding_step = ?, " +
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
      )
      .bind(step, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Audit each forward step transition so we can build a funnel.
  if ((existing?.onboarding_step ?? 0) < step) {
    void auditAction({
      userId: user.id,
      action: "onboarding.step_advanced",
      resourceType: "profile",
      resourceId: user.id,
      success: true,
      metadata: { from: existing?.onboarding_step ?? 0, to: step },
    });
    try {
      const env = await getEnvAsync();
      // First forward move out of step 0 marks the funnel entry; every
      // forward move emits a step-completed event with the step number.
      if ((existing?.onboarding_step ?? 0) === 0 && !existing?.onboarding_completed_at) {
        track(env, "onboarding_started", { userId: user.id });
      }
      track(env, "onboarding_step_completed", {
        userId:   user.id,
        metadata: { step: String(step) },
      });
    } catch { /* analytics is best-effort */ }
  }

  return {};
}

/**
 * Record that the user chose "Skip for now" on the bank-connection step.
 * Durable record lands in audit_log (D1) + the analytics funnel — there is
 * deliberately no profiles column for this; "has accounts" is derivable.
 */
export async function skipOnboardingPlaid() {
  const { user } = await requireUser();
  void auditAction({
    userId:       user.id,
    action:       "onboarding.plaid_skipped",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
  });
  try {
    track(await getEnvAsync(), "onboarding_skipped", {
      userId:   user.id,
      metadata: { step: "plaid" },
    });
  } catch { /* analytics is best-effort */ }
  return {};
}

/**
 * Record the user's explicit acceptance of the Terms & Conditions and Privacy
 * Policy at onboarding step 0.
 *
 * This is the SERVER-SIDE enforcement of the step-0 checkbox. The durable
 * acceptance record (the profiles {terms,privacy}_accepted_at + _version
 * columns AND the hash-chained audit_log entries) is only ever written when
 * the client sends an explicit `accepted === true` here — so the record can
 * never assert consent the server didn't actually receive. This mirrors the
 * server-validated acceptance flag on the coach signup path
 * (`acceptedFlag` in app/(main)/coaches/apply/actions.ts).
 *
 * Recorded at step 0 (not at completion) so the record survives a user who
 * accepts, advances, then resumes the wizard from another device days later —
 * completeOnboarding() verifies this durable record rather than trusting a
 * transient client flag. Idempotent: COALESCE preserves the first timestamp.
 */
export async function acceptOnboardingTerms(input: { accepted: boolean; ua?: string | null }) {
  if (input?.accepted !== true) {
    return { error: "Please accept the Terms & Conditions and Privacy Policy to continue." };
  }

  const { user, db } = await requireUser();
  const acceptedAt = new Date().toISOString();

  // Capture the acceptance IP + User-Agent. IP comes from server-side request
  // headers (reliable in CF runtime). UA is passed from the client via the
  // `ua` parameter (navigator.userAgent) because in the CF/OpenNext runtime
  // Server Actions may not surface request headers — the header store is empty
  // rather than throwing, so the try/catch below wouldn't help. Client UA is
  // equally valid evidence: it's the device the user was actually using.
  let ip: string | null = null;
  let ua: string | null = input.ua?.slice(0, 512) ?? null;
  try {
    const h = await headers();
    ip = h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
    // Only fall back to header UA if the client didn't supply one.
    if (!ua) ua = h.get("user-agent")?.slice(0, 512) ?? null;
  } catch { /* no request context — ip/ua fall back to null */ }

  try {
    await db
      .prepare(
        `UPDATE profiles SET
           terms_accepted_at   = COALESCE(terms_accepted_at,   ?),
           terms_version       = COALESCE(terms_version,       ?),
           terms_accepted_ip   = COALESCE(terms_accepted_ip,   ?),
           terms_accepted_ua   = COALESCE(terms_accepted_ua,   ?),
           terms_content_hash  = COALESCE(terms_content_hash,  ?),
           privacy_accepted_at = COALESCE(privacy_accepted_at, ?),
           privacy_version     = COALESCE(privacy_version,     ?),
           privacy_accepted_ip = COALESCE(privacy_accepted_ip, ?),
           privacy_accepted_ua = COALESCE(privacy_accepted_ua, ?),
           privacy_content_hash = COALESCE(privacy_content_hash, ?),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(
        acceptedAt, TERMS_VERSION, ip, ua, TERMS_CONTENT_HASH,
        acceptedAt, PRIVACY_VERSION, ip, ua, PRIVACY_CONTENT_HASH,
        user.id,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  void auditAction({
    userId:       user.id,
    action:       "legal.terms_accepted",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { version: TERMS_VERSION, content_hash: TERMS_CONTENT_HASH, accepted_at: acceptedAt, ip, ua, surface: "onboarding" },
  });
  void auditAction({
    userId:       user.id,
    action:       "legal.privacy_accepted",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { version: PRIVACY_VERSION, content_hash: PRIVACY_CONTENT_HASH, accepted_at: acceptedAt, ip, ua, surface: "onboarding" },
  });

  return {};
}

/**
 * Mark onboarding complete. Idempotent — subsequent calls don't reset the
 * timestamp. After this, middleware lets the user reach /app/*. The wizard's
 * Accounts step calls this directly, and the method-aware redirect at the
 * bottom carries the user straight into the next onboarding phase (method
 * picker or the resolved method's setup flow) — onboarding presents as ONE
 * continuous flow; only a user whose budget setup is already complete lands
 * on the dashboard.
 */
export async function completeOnboarding() {
  const { user, db } = await requireUser();

  const existing = await db
    .prepare("SELECT onboarding_completed_at, terms_accepted_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ onboarding_completed_at: string | null; terms_accepted_at: string | null }>();

  if (existing?.onboarding_completed_at) {
    // Already complete — don't overwrite the original timestamp. The caller
    // navigates client-side; the row is already stamped so the middleware
    // gate lets the destination through without the bridge cookie.
    return {};
  }

  // Server-side gate: onboarding cannot complete unless acceptance of the
  // Terms + Privacy Policy was already recorded (acceptOnboardingTerms at
  // step 0). Without this, completeOnboarding would stamp an acceptance the
  // server never verified — a record that asserts consent that may not have
  // happened is worse than none. The wizard gates the checkbox client-side;
  // this is the authoritative server-side enforcement.
  if (!existing?.terms_accepted_at) {
    return { error: "Please accept the Terms & Conditions and Privacy Policy to continue." };
  }

  const completedAt = new Date().toISOString();
  try {
    // Stamp terms + privacy acceptance against the row at the same
    // moment we mark onboarding complete. The wizard required the TOS
    // checkbox at step 0 — this write is the durable record of that
    // consent. COALESCE so re-runs (post-completion re-entry) don't
    // overwrite the original acceptance timestamp.
    await db
      .prepare(
        `UPDATE profiles SET
           onboarding_step           = ?,
           onboarding_completed_at   = ?,
           terms_accepted_at         = COALESCE(terms_accepted_at,    ?),
           terms_version             = COALESCE(terms_version,        ?),
           terms_accepted_ua         = COALESCE(terms_accepted_ua,    ?),
           terms_content_hash        = COALESCE(terms_content_hash,   ?),
           privacy_accepted_at       = COALESCE(privacy_accepted_at,  ?),
           privacy_version           = COALESCE(privacy_version,      ?),
           privacy_accepted_ua       = COALESCE(privacy_accepted_ua,  ?),
           privacy_content_hash      = COALESCE(privacy_content_hash, ?),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(
        ONBOARDING_TOTAL_STEPS - 1,
        completedAt,
        completedAt, TERMS_VERSION, null, TERMS_CONTENT_HASH,
        completedAt, PRIVACY_VERSION, null, PRIVACY_CONTENT_HASH,
        user.id,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  // Bust the cached profile so the middleware onboarding gate sees the
  // completion immediately (belt-and-suspenders alongside the
  // mic-onboarding-done bridge cookie set by the wizard).
  try {
    const env = await getEnvAsync();
    const { invalidateProfileCache } = await import("@/lib/subscription");
    await invalidateProfileCache(env.KV_CACHE, user.id);
  } catch { /* non-fatal — 30s TTL + bridge cookie cover it */ }

  void auditAction({
    userId: user.id,
    action: "onboarding.completed",
    resourceType: "profile",
    resourceId: user.id,
    success: true,
    metadata: { completed_at: completedAt },
  });
  try {
    track(await getEnvAsync(), "onboarding_completed", { userId: user.id });
  } catch { /* analytics is best-effort */ }
  // Versioned legal-acceptance audit entries. Always written on the
  // completion path — even if the profiles row already had a prior
  // acceptance stamp, this records the user re-affirmed by completing
  // the wizard again. The hash-chained audit log is the legally durable
  // proof; the profiles row is the convenient lookup.
  void auditAction({
    userId:       user.id,
    action:       "legal.terms_accepted",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { version: TERMS_VERSION, content_hash: TERMS_CONTENT_HASH, accepted_at: completedAt, surface: "onboarding" },
  });
  void auditAction({
    userId:       user.id,
    action:       "legal.privacy_accepted",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { version: PRIVACY_VERSION, content_hash: PRIVACY_CONTENT_HASH, accepted_at: completedAt, surface: "onboarding" },
  });

  // Welcome email + in-app notification. Fire-and-forget so a Resend hiccup
  // doesn't block the user from landing on the app dashboard.
  const profile = await db
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ full_name: string | null }>();
  const firstName = profile?.full_name?.split(" ")[0] ?? null;
  const email     = user.email ?? null;

  if (email) {
    const { sendWelcomeEmail } = await import("@/lib/email");
    const { logger } = await import("@/lib/log");
    void sendWelcomeEmail(email, firstName).catch((err) =>
      logger.error("onboarding.welcome_email_failed", { err, module: "onboarding.actions" }),
    );
  }
  const { notify } = await import("@/lib/notifications");
  void notify({
    userId:    user.id,
    type:      "system",
    title:     "You're all set up",
    body:      "Connect a bank to start tracking transactions, or jump in and build your first budget.",
    actionUrl: "/app/accounts",
  });

  revalidatePath("/app");
  revalidatePath("/app/onboarding");

  // Set a short-lived cookie so the middleware's onboarding gate doesn't
  // send the user back to /app/onboarding if the D1 write hasn't propagated
  // to the read replica by the time the next request arrives (D1 eventual
  // consistency). 60 s is plenty — the cookie is cleared on the next
  // successful profile read in middleware once the replica catches up.
  const cookieStore = await cookies();
  cookieStore.set("mic-onboarding-done", "1", {
    path:     "/",
    httpOnly: true,
    secure:   true,
    sameSite: "lax",
    maxAge:   60,
  });

  // Method-aware destination (Sprint 2): a consumer whose budget setup isn't
  // done yet lands in their resolved method's setup flow — or the method
  // picker when nothing is resolved (direct signup, or coach allows choice).
  // Best-effort: any resolution failure falls back to the dashboard.
  let destination = "/app";
  try {
    const env = await getEnvAsync();
    const { resolveClientBudgetMethodDetailed } = await import("@/lib/budget-methods/resolve");
    const { IMPLEMENTED_METHODS, METHOD_ONBOARDING_PATH } = await import("@/lib/budget-methods/types");
    const resolved = await resolveClientBudgetMethodDetailed(env, user.id);
    if (!resolved.setupComplete) {
      destination =
        resolved.method && (IMPLEMENTED_METHODS as readonly string[]).includes(resolved.method)
          ? METHOD_ONBOARDING_PATH[resolved.method as (typeof IMPLEMENTED_METHODS)[number]]
          : "/app/onboarding/method";
    }
  } catch { /* fall back to /app */ }

  // Server-side redirect so the browser follows the redirect before the
  // client code after `await completeOnboarding()` can fire router.refresh()
  // (which would re-render the onboarding page at step 0).
  redirect(destination);
}

/**
 * Persist the three-question onboarding survey. Idempotent UPSERT on
 * user_id. Stored in `onboarding_answers` so the First-Insight engine and
 * weekly Budget Health Score can read the user's stated goals.
 */
export async function saveOnboardingAnswers(input: OnboardingAnswers) {
  const parsed = validateInput(input, onboardingAnswersSchema);
  if (!parsed.ok) return { error: parsed.error };

  const { user, db } = await requireUser();
  const { monthlyTakeHome, biggestStress, emergencyFundStatus } = parsed.data;

  try {
    await db
      .prepare(
        `INSERT INTO onboarding_answers
           (id, user_id, monthly_take_home, biggest_stress, emergency_fund_status)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           monthly_take_home     = excluded.monthly_take_home,
           biggest_stress        = excluded.biggest_stress,
           emergency_fund_status = excluded.emergency_fund_status`,
      )
      .bind(crypto.randomUUID(), user.id, monthlyTakeHome, biggestStress, emergencyFundStatus)
      .run();

    // Mirror the income figure onto profiles so existing income-aware code
    // (analytics, debt payoff, etc.) keeps working without a join.
    await db
      .prepare(
        `UPDATE profiles SET monthly_income_cents = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
      )
      .bind(monthlyTakeHome, user.id)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  void auditAction({
    userId: user.id,
    action: "onboarding.answers_saved",
    resourceType: "profile",
    resourceId: user.id,
    success: true,
    metadata: { biggest_stress: biggestStress, emergency_fund_status: emergencyFundStatus },
  });

  return {};
}
