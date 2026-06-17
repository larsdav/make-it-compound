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
 * Side effects (via markOnboardingComplete): audit-log entry, welcome email,
 * "You're all set up" in-app notification (both fire-and-forget) — and a
 * profile-cache bust so the gate sees the completion immediately.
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
 *
 * NOTE: the budget-method `complete` routes also call markOnboardingComplete
 * (with no `legal` — relying on the acceptance recorded at method selection)
 * so onboarding finishes atomically with budget setup. This route remains the
 * celebration-screen path and the inline-acceptance recorder.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { markOnboardingComplete } from "@/lib/onboarding/complete";
import { unauthorized, badRequest } from "@/lib/api-error";

export async function POST(req: Request) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  let acceptedTerms = false;
  try {
    const body = (await req.json()) as { acceptedTerms?: unknown } | null;
    acceptedTerms = body?.acceptedTerms === true;
  } catch { /* empty / non-JSON body — treated as no acceptance flag */ }

  // The acceptance IP + User-Agent are the durable consent record (audit_log
  // is purged after 90 days; the profiles columns are permanent). Pass them
  // only when the client asserts acceptance — when it doesn't and none is on
  // file, markOnboardingComplete refuses rather than stamp unverified consent.
  const legal = acceptedTerms
    ? {
        ip:
          req.headers.get("cf-connecting-ip") ??
          req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
          null,
        ua: req.headers.get("user-agent")?.slice(0, 512) ?? null,
        surface: "mobile_onboarding",
      }
    : null;

  const result = await markOnboardingComplete(env.DB_CORE, env, user.id, {
    source:    "mobile",
    userEmail: user.email,
    legal,
  });

  if (!result.completed) {
    return badRequest("You must accept the Terms & Conditions and Privacy Policy to continue.");
  }

  return NextResponse.json({ completedAt: result.completedAt });
}
