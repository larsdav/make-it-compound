/**
 * POST /api/onboarding/complete
 *
 * Mobile parity for `completeOnboarding` in
 * `app/(app)/app/onboarding/actions.ts`. Marks the caller's profile as
 * having finished onboarding so the next `/api/mobile/boot` returns a
 * non-null `onboardingCompletedAt` and the mobile RouteGuard stops
 * redirecting to the onboarding flow.
 *
 * Idempotent: if the row already has a completion timestamp, this is a
 * no-op (returns the existing value).
 *
 * Side effects (same as the Server Action):
 *   - Audit-log entry
 *   - Welcome email (fire-and-forget)
 *   - "You're all set up" in-app notification (fire-and-forget)
 *
 * Web continues to use the Server Action so it can `redirect("/app")`
 * server-side. Mobile gets a JSON response and routes client-side.
 *
 * Legal acceptance: mobile has no separate "accept terms" step, so this
 * route records acceptance inline. The caller MUST send `{ acceptedTerms:
 * true }` the first time it completes onboarding (mirrors the web step-0
 * checkbox and the coach signup `acceptedFlag`). Without it — and unless a
 * prior acceptance is already on file — completion is rejected, so we never
 * mark onboarding complete (or grant /app access) without a recorded,
 * server-verified acceptance.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { ONBOARDING_TOTAL_STEPS } from "@/schemas/domain/lifecycle";
import { TERMS_VERSION, PRIVACY_VERSION } from "@/lib/legal/versions";
import { unauthorized, serverError, badRequest } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.onboarding.complete" });

export async function POST(req: Request) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  let acceptedTerms = false;
  try {
    const body = (await req.json()) as { acceptedTerms?: unknown } | null;
    acceptedTerms = body?.acceptedTerms === true;
  } catch { /* empty / non-JSON body — treated as no acceptance flag */ }

  const existing = await env.DB_CORE
    .prepare("SELECT onboarding_completed_at, terms_accepted_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ onboarding_completed_at: string | null; terms_accepted_at: string | null }>();

  if (existing?.onboarding_completed_at) {
    return NextResponse.json({ completedAt: existing.onboarding_completed_at });
  }

  // Require a server-verified acceptance: either already on file, or sent now.
  if (!existing?.terms_accepted_at && !acceptedTerms) {
    return badRequest("You must accept the Terms & Conditions and Privacy Policy to continue.");
  }

  const completedAt = new Date().toISOString();

  // Record acceptance inline if it isn't already on file. COALESCE preserves
  // any earlier timestamp. This is the durable consent record for mobile.
  if (!existing?.terms_accepted_at) {
    // The acceptance IP goes into audit_log AND onto the profiles row —
    // audit_log is purged after 90 days, so the profiles columns are the
    // permanent IP record.
    const ip =
      req.headers.get("cf-connecting-ip") ??
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      null;
    try {
      await env.DB_CORE
        .prepare(
          `UPDATE profiles SET
             terms_accepted_at   = COALESCE(terms_accepted_at,   ?),
             terms_version       = COALESCE(terms_version,       ?),
             terms_accepted_ip   = COALESCE(terms_accepted_ip,   ?),
             privacy_accepted_at = COALESCE(privacy_accepted_at, ?),
             privacy_version     = COALESCE(privacy_version,     ?),
             privacy_accepted_ip = COALESCE(privacy_accepted_ip, ?),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ?`,
        )
        .bind(completedAt, TERMS_VERSION, ip, completedAt, PRIVACY_VERSION, ip, user.id)
        .run();
    } catch (err) {
      log.error("legal_stamp_failed", { userId: user.id, err });
      return serverError();
    }

    void auditAction({
      userId:       user.id,
      action:       "legal.terms_accepted",
      resourceType: "profile",
      resourceId:   user.id,
      success:      true,
      metadata:     { version: TERMS_VERSION, accepted_at: completedAt, ip, surface: "mobile_onboarding" },
    });
    void auditAction({
      userId:       user.id,
      action:       "legal.privacy_accepted",
      resourceType: "profile",
      resourceId:   user.id,
      success:      true,
      metadata:     { version: PRIVACY_VERSION, accepted_at: completedAt, ip, surface: "mobile_onboarding" },
    });
  }

  try {
    await env.DB_CORE
      .prepare(
        `UPDATE profiles SET onboarding_step = ?,
           onboarding_completed_at = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(ONBOARDING_TOTAL_STEPS - 1, completedAt, user.id)
      .run();
  } catch (err) {
    log.error("update_failed", { userId: user.id, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "onboarding.completed",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata:     { completed_at: completedAt, source: "mobile" },
  });

  // Welcome email + in-app notification — fire-and-forget. Failures
  // shouldn't block the caller from finishing onboarding.
  if (user.email) {
    void import("@/lib/email").then(({ sendWelcomeEmail }) => {
      const profile = env.DB_CORE
        .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ full_name: string | null }>();
      return profile.then((p) => sendWelcomeEmail(user.email!, p?.full_name?.split(" ")[0] ?? null));
    }).catch((e) => log.error("welcome_email_failed", { userId: user.id, err: e }));
  }

  void import("@/lib/notifications").then(({ notify }) => notify({
    userId:    user.id,
    type:      "system",
    title:     "You're all set up",
    body:      "Connect a bank to start tracking transactions, or jump in and build your first budget.",
    actionUrl: "/app/accounts",
  })).catch((e) => log.error("notify_failed", { userId: user.id, err: e }));

  return NextResponse.json({ completedAt });
}
