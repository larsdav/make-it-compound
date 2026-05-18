import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createCoachCheckoutSession } from "@/lib/coach/billing";
import { auditAction } from "@/lib/audit";
import { SITE_URL } from "@/lib/constants";

const BodySchema = z.object({
  plan: z.enum(["starter", "growth", "pro"]),
});

/**
 * POST /api/coach/stripe/checkout
 *
 * Coach-only. Requires the caller to be an approved coach (coach_profiles.
 * application_status='approved'). Returns a Stripe Checkout Session URL
 * the client should redirect to.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from("coach_profiles")
    .select("application_status")
    .eq("id", user.id)
    .maybeSingle();
  // 404 (anti-enumeration) for non-coaches.
  if (!profile || profile.application_status !== "approved") return new NextResponse(null, { status: 404 });

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ ok: false, error: "invalid_plan" }, { status: 400 });

  const result = await createCoachCheckoutSession({
    coachId:    user.id,
    coachEmail: user.email ?? "",
    plan:       parsed.data.plan,
    successUrl: `${SITE_URL}/coach?welcome=true`,
    cancelUrl:  `${SITE_URL}/coach/onboarding`,
  });
  if (!result.url) return NextResponse.json({ ok: false, error: result.error ?? "checkout_failed" }, { status: 500 });

  void auditAction({
    userId:       user.id,
    action:       "coach.subscription.checkout_started",
    resourceType: "coach_subscription",
    resourceId:   user.id,
    success:      true,
    metadata:     { plan: parsed.data.plan },
  });

  return NextResponse.json({ ok: true, url: result.url });
}
