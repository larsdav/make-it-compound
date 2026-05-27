import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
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
  const user = await getApiUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  // 404 (anti-enumeration) for non-coaches.
  if (!profile || profile.application_status !== "approved") return new NextResponse(null, { status: 404 });

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ ok: false, error: "invalid_plan" }, { status: 400 });

  let result: { url: string | null; error?: string };
  try {
    result = await createCoachCheckoutSession({
      coachId:    user.id,
      coachEmail: user.email ?? "",
      plan:       parsed.data.plan,
      successUrl: `${SITE_URL}/coach?welcome=true`,
      cancelUrl:  `${SITE_URL}/coach/onboarding`,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "checkout_failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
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
