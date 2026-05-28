import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { createCoachPortalSession } from "@/lib/coach/billing";
import { SITE_URL } from "@/lib/constants";
import { apiError, serverError } from "@/lib/api-error";

/**
 * POST /api/coach/stripe/portal
 * Returns a Stripe Customer Portal URL the coach can use to manage billing.
 */
export async function POST(): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return new NextResponse(null, { status: 404 });

  let result: { url: string | null; error?: string };
  try {
    result = await createCoachPortalSession({
      coachId:   user.id,
      returnUrl: `${SITE_URL}/coach/settings`,
    });
  } catch (err) {
    console.error("[coach/portal] failed:", err instanceof Error ? err.message : err);
    return serverError("Could not open billing portal.");
  }
  if (!result.url) return apiError(500, result.error ?? "portal_failed", { code: "portal_failed" });
  return NextResponse.json({ ok: true, url: result.url });
}
