import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { createCoachCheckoutSession } from "@/lib/coach/billing";
import { auditAction } from "@/lib/audit";
import { SITE_URL } from "@/lib/constants";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.billing.checkout" });

const BodySchema = z.object({
  plan: z.enum(["starter", "growth", "pro"]),
});

/**
 * POST /api/coach/billing/checkout
 *
 * Coach-only. Requires the caller to be an approved coach (coach_profiles.
 * application_status='approved'). Returns a billing-provider checkout session
 * URL the client should redirect to.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  // 404 (anti-enumeration) for non-coaches.
  if (!profile || profile.application_status !== "approved") return new NextResponse(null, { status: 404 });

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("invalid_plan", parsed.error.issues);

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
    log.error("checkout_session_failed", { coachId: user.id, plan: parsed.data.plan, err });
    return serverError("Could not start checkout. Please try again.");
  }
  // Already-subscribed coaches must change plans via the portal — a fresh
  // checkout would create a second subscription (double-bill). Stable code so
  // the UI can redirect to the portal instead of showing a raw error.
  if (result.error === "already_subscribed") {
    return apiError(409, "You already have an active plan. Use Manage billing to switch plans.", { code: "already_subscribed" });
  }
  // Unset PADDLE_COACH_*_PRICE_ID — a server config problem, not the coach's.
  // Same stable code + copy as the consumer checkout route; the specific
  // missing var is logged in createCoachCheckoutSession, never echoed here.
  if (result.error === "billing_unconfigured") {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }
  if (!result.url) {
    // Never echo an internal error string to the client — log it, return a
    // generic message with the stable code.
    log.error("checkout_no_url", { coachId: user.id, plan: parsed.data.plan, error: result.error ?? null });
    return apiError(500, "Could not start checkout. Please try again.", { code: "checkout_failed" });
  }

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
