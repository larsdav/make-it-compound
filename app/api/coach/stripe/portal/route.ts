import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { createCoachPortalSession } from "@/lib/coach/billing";
import { SITE_URL } from "@/lib/constants";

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
    const message = err instanceof Error ? err.message : "portal_failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
  if (!result.url) return NextResponse.json({ ok: false, error: result.error ?? "portal_failed" }, { status: 500 });
  return NextResponse.json({ ok: true, url: result.url });
}
