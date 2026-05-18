import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createCoachPortalSession } from "@/lib/coach/billing";
import { SITE_URL } from "@/lib/constants";

/**
 * POST /api/coach/stripe/portal
 * Returns a Stripe Customer Portal URL the coach can use to manage billing.
 */
export async function POST(): Promise<NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new NextResponse(null, { status: 404 });

  const result = await createCoachPortalSession({
    coachId:   user.id,
    returnUrl: `${SITE_URL}/coach/settings`,
  });
  if (!result.url) return NextResponse.json({ ok: false, error: result.error ?? "portal_failed" }, { status: 500 });
  return NextResponse.json({ ok: true, url: result.url });
}
