/**
 * Shared ACCOUNT-onboarding completion + legal-acceptance routines.
 *
 * Two writes were historically tangled in `POST /api/onboarding/complete`
 * (the mobile celebration screen). They're factored here so the budget-method
 * `complete` routes can ALSO finish onboarding — making
 * `profiles.onboarding_completed_at` advance atomically with
 * `budget_setup.completed_at` instead of lagging it.
 *
 * Why this matters (2026-06-17 trapped-coach incident): mobile's flow finishes
 * budget-method setup (stamps `budget_setup.completed_at`) BEFORE the
 * celebration screen stamps `onboarding_completed_at`. A user who finished
 * setup but never tapped the celebration button was left budget-complete +
 * onboarding-incomplete — re-entering onboarding, the method picker saw the
 * complete setup and bounced to /(app), which the onboarding gate bounced
 * straight back: an infinite loop. Web never hits this because it completes
 * onboarding at the Accounts step, BEFORE method setup. Calling
 * `markOnboardingComplete` from each method `complete` route closes the gap on
 * the mobile ordering; on web it's a no-op (onboarding already complete).
 *
 * Terms gate: onboarding NEVER completes without a recorded Terms + Privacy
 * acceptance. The celebration route passes `legal` (IP/UA) to record consent
 * inline (mobile has no separate accept-terms step); the method `complete`
 * routes pass none, so they complete onboarding ONLY when an acceptance is
 * already on file (mobile records it at method selection) and otherwise no-op
 * — never asserting unverified consent.
 */

import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ONBOARDING_TOTAL_STEPS } from "@/schemas/domain/lifecycle";
import { TERMS_VERSION, PRIVACY_VERSION } from "@/lib/legal/versions";
import { TERMS_CONTENT_HASH, PRIVACY_CONTENT_HASH } from "@/lib/legal/content";

const log = logger.child({ module: "lib.onboarding.complete" });

/** Minimal env surface the completion side effects need (the KV profile-cache
 *  bust). Pick from CompoundEnv so the KVNamespace type matches callers. */
type OnboardingEnv = Pick<CompoundEnv, "KV_CACHE">;

export interface LegalContext {
  ip: string | null;
  ua: string | null;
  /** Free-text audit tag for where consent was captured. */
  surface: string;
}

/**
 * Record Terms + Privacy acceptance against the profile if none is on file
 * yet (COALESCE preserves an earlier acceptance — idempotent). Writes the
 * versioned legal audit entries on first record. Safe to call before
 * onboarding completes (mobile records consent at method selection so the
 * method `complete` route can finish onboarding atomically).
 *
 * Returns true when it recorded a fresh acceptance, false when one already
 * existed (or the row was missing).
 */
export async function recordTermsAcceptanceIfMissing(
  db: D1Queryable,
  userId: string,
  legal: LegalContext,
): Promise<boolean> {
  const existing = await db
    .prepare("SELECT terms_accepted_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ terms_accepted_at: string | null }>();
  if (existing?.terms_accepted_at) return false;

  const acceptedAt = new Date().toISOString();
  await db
    .prepare(
      `UPDATE profiles SET
         terms_accepted_at    = COALESCE(terms_accepted_at,    ?),
         terms_version        = COALESCE(terms_version,        ?),
         terms_accepted_ip    = COALESCE(terms_accepted_ip,    ?),
         terms_accepted_ua    = COALESCE(terms_accepted_ua,    ?),
         terms_content_hash   = COALESCE(terms_content_hash,   ?),
         privacy_accepted_at  = COALESCE(privacy_accepted_at,  ?),
         privacy_version      = COALESCE(privacy_version,      ?),
         privacy_accepted_ip  = COALESCE(privacy_accepted_ip,  ?),
         privacy_accepted_ua  = COALESCE(privacy_accepted_ua,  ?),
         privacy_content_hash = COALESCE(privacy_content_hash, ?),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(
      acceptedAt, TERMS_VERSION, legal.ip, legal.ua, TERMS_CONTENT_HASH,
      acceptedAt, PRIVACY_VERSION, legal.ip, legal.ua, PRIVACY_CONTENT_HASH,
      userId,
    )
    .run();

  void auditAction({
    userId, action: "legal.terms_accepted", resourceType: "profile", resourceId: userId, success: true,
    metadata: { version: TERMS_VERSION, content_hash: TERMS_CONTENT_HASH, accepted_at: acceptedAt, ip: legal.ip, ua: legal.ua, surface: legal.surface },
  });
  void auditAction({
    userId, action: "legal.privacy_accepted", resourceType: "profile", resourceId: userId, success: true,
    metadata: { version: PRIVACY_VERSION, content_hash: PRIVACY_CONTENT_HASH, accepted_at: acceptedAt, ip: legal.ip, ua: legal.ua, surface: legal.surface },
  });
  return true;
}

export type MarkOnboardingOutcome =
  | { completed: true; completedAt: string; firstCompletion: boolean }
  /** Refused: no Terms acceptance on file and none supplied to record. */
  | { completed: false; reason: "no_terms" };

/**
 * Idempotently finish ACCOUNT onboarding: stamp `onboarding_step` +
 * `onboarding_completed_at`, bust the KV profile cache (gate column), and —
 * on the FIRST completion only — fire the welcome email + "all set"
 * notification. Re-running never overwrites the original timestamp.
 *
 * Pass `legal` to record consent inline when none is on file (the celebration
 * route). Without it, completion is REFUSED when no acceptance exists yet.
 */
export async function markOnboardingComplete(
  db: D1Queryable,
  env: OnboardingEnv,
  userId: string,
  opts: {
    /** Audit tag: "mobile" (celebration) | "budget_setup_complete" (method finish). */
    source: string;
    userEmail?: string | null;
    /** When set, records Terms/Privacy acceptance if none is on file. */
    legal?: LegalContext | null;
  },
): Promise<MarkOnboardingOutcome> {
  const existing = await db
    .prepare("SELECT onboarding_completed_at, terms_accepted_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ onboarding_completed_at: string | null; terms_accepted_at: string | null }>();

  // Already complete — don't overwrite the original timestamp.
  if (existing?.onboarding_completed_at) {
    return { completed: true, completedAt: existing.onboarding_completed_at, firstCompletion: false };
  }

  // Server-side gate: never stamp onboarding (or grant /app) without a
  // verified Terms acceptance. Record it inline when the caller supplied one.
  if (!existing?.terms_accepted_at) {
    if (!opts.legal) return { completed: false, reason: "no_terms" };
    await recordTermsAcceptanceIfMissing(db, userId, opts.legal);
  }

  const completedAt = new Date().toISOString();
  await db
    .prepare(
      `UPDATE profiles SET onboarding_step = ?,
         onboarding_completed_at = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(ONBOARDING_TOTAL_STEPS - 1, completedAt, userId)
    .run();

  // `onboarding_completed_at` is a gate column cached in KV (`profile:<userId>`)
  // and read by the web middleware on every /app request — bust it so the next
  // request doesn't redirect a just-finished user back into onboarding.
  try {
    const { invalidateProfileCache } = await import("@/lib/subscription");
    await invalidateProfileCache(env.KV_CACHE, userId);
  } catch { /* non-fatal — short TTL covers it */ }

  void auditAction({
    userId, action: "onboarding.completed", resourceType: "profile", resourceId: userId, success: true,
    metadata: { completed_at: completedAt, source: opts.source },
  });

  // Welcome email + "you're all set" notification — fire-and-forget, first
  // completion only. Failures never block the caller.
  if (opts.userEmail) {
    const email = opts.userEmail;
    void import("@/lib/email").then(({ sendWelcomeEmail }) =>
      db.prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1").bind(userId).first<{ full_name: string | null }>()
        .then((p) => sendWelcomeEmail(email, p?.full_name?.split(" ")[0] ?? null)),
    ).catch((e) => log.error("welcome_email_failed", { userId, err: e }));
  }
  void import("@/lib/notifications").then(({ notify }) => notify({
    userId, type: "system", title: "You're all set up",
    body: "Connect a bank to start tracking transactions, or jump in and build your first budget.",
    actionUrl: "/app/accounts",
  })).catch((e) => log.error("notify_failed", { userId, err: e }));

  return { completed: true, completedAt, firstCompletion: true };
}
