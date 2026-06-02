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
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { ONBOARDING_TOTAL_STEPS } from "@/schemas/domain/lifecycle";
import { unauthorized, serverError } from "@/lib/api-error";

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  const existing = await env.DB_CORE
    .prepare("SELECT onboarding_completed_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ onboarding_completed_at: string | null }>();

  if (existing?.onboarding_completed_at) {
    return NextResponse.json({ completedAt: existing.onboarding_completed_at });
  }

  const completedAt = new Date().toISOString();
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
    console.error("[api/onboarding/complete] update failed:", err instanceof Error ? err.message : err);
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
    }).catch((e) => console.error("[api/onboarding/complete] welcome email failed:", e instanceof Error ? e.message : e));
  }

  void import("@/lib/notifications").then(({ notify }) => notify({
    userId:    user.id,
    type:      "system",
    title:     "You're all set up",
    body:      "Connect a bank to start tracking transactions, or jump in and build your first budget.",
    actionUrl: "/app/accounts",
  })).catch((e) => console.error("[api/onboarding/complete] notify failed:", e instanceof Error ? e.message : e));

  return NextResponse.json({ completedAt });
}
