/**
 * GET /api/coach/onboarding/progress — the coach's post-approval checklist
 * state (coach_onboarding_progress). `should_show` is false once the
 * checklist is completed/dismissed — and for coaches approved before the
 * checklist existed, whose row is backfilled as completed on first read so
 * it never appears retroactively.
 *
 * Gate: coach/admin role. Read-only — step completion happens as side
 * effects of the real actions (see lib/coach/onboarding.ts).
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { getCoachOnboardingChecklistState, getCoachOnboardingProgress } from "@/lib/coach/onboarding";
import type { CoachOnboardingProgressResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.onboarding.progress" });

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

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const coach = await requireCoach();
  if (!coach) return forbidden();

  try {
    const state = await getCoachOnboardingChecklistState(coach.id);
    // When hidden, still report the (possibly backfilled) raw step flags so
    // the response shape stays uniform for mobile.
    const progress = state?.progress ?? (await getCoachOnboardingProgress(coach.id));
    const body: CoachOnboardingProgressResponse = {
      step_methodology_set:         progress?.stepMethodologySet ?? false,
      step_custom_template_created: progress?.stepCustomTemplateCreated ?? false,
      step_first_client_invited:    progress?.stepFirstClientInvited ?? false,
      step_first_session_note:      progress?.stepFirstSessionNote ?? false,
      completed_at:                 progress?.completedAt ?? null,
      should_show:                  state !== null,
      custom_step_applicable:       state?.customStepApplicable ?? false,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: coach.id, err });
    return serverError();
  }
}
