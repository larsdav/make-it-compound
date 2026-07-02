import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { createCoachPortalSession } from "@/lib/coach/billing";
import { SITE_URL } from "@/lib/constants";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.billing.portal" });

/**
 * POST /api/coach/billing/portal
 *
 * Coach-only. Requires the caller to be an approved coach (coach_profiles.
 * application_status='approved') — same gate as the checkout route. Returns a
 * billing-provider customer portal URL the coach can use to manage billing.
 */
export async function POST(): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  // 404 (anti-enumeration) for non-coaches.
  if (!profile || profile.application_status !== "approved") return new NextResponse(null, { status: 404 });

  let result: { url: string | null; error?: string };
  try {
    result = await createCoachPortalSession({
      coachId:   user.id,
      returnUrl: `${SITE_URL}/coach/settings`,
    });
  } catch (err) {
    log.error("portal_session_failed", { coachId: user.id, err });
    return serverError("Could not open billing portal.");
  }
  if (!result.url) return apiError(500, result.error ?? "portal_failed", { code: "portal_failed" });
  return NextResponse.json({ ok: true, url: result.url });
}
