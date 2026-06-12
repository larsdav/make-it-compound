/**
 * POST /api/coach/onboarding/dismiss — permanently dismiss the post-approval
 * onboarding checklist (sets coach_onboarding_progress.completed_at). Also
 * how "You're all set!" completion is acknowledged. Idempotent; partial
 * progress is respected — dismissal never requires finishing the steps.
 *
 * Gate: coach/admin role. No body.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { dismissCoachOnboarding } from "@/lib/coach/onboarding";

const log = logger.child({ module: "api.coach.onboarding.dismiss" });

async function requireCoach(): Promise<{ id: string } | null> {
  const user = await getApiUser();
  if (!user) return null;
  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") return null;
  return { id: user.id };
}

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const coach = await requireCoach();
  if (!coach) return forbidden();

  try {
    await dismissCoachOnboarding(coach.id);
    void auditAction({
      userId:       coach.id,
      action:       "coach.onboarding.dismissed",
      resourceType: "coach_onboarding_progress",
      resourceId:   coach.id,
      success:      true,
    });
    return NextResponse.json({ dismissed: true });
  } catch (err) {
    log.error("dismiss_failed", { userId: coach.id, err });
    return serverError();
  }
}
