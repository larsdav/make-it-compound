import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { changeCoachPlan } from "@/lib/coach/billing";
import { providerErrorFields } from "@/lib/billing";
import { apiError, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.billing.change-plan" });

const BodySchema = z.object({ plan: z.enum(["starter", "growth", "pro"]) });

/**
 * POST /api/coach/billing/change-plan
 *
 * Coach-only. Switches the coach's plan IN PLACE (upgrade/downgrade) on their
 * existing subscription via the provider API — Paddle's customer portal can't
 * self-serve plan switches (it only offers cancel). The resulting
 * `subscription.updated` webhook writes the new plan + client_limit and
 * re-syncs seat overage. Initial plan selection (no live sub) uses checkout.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  // 404 (anti-enumeration) for non-coaches.
  if (!user) return new NextResponse(null, { status: 404 });

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  if (!profile || profile.application_status !== "approved") return new NextResponse(null, { status: 404 });

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("invalid_plan", parsed.error.issues);

  let result: Awaited<ReturnType<typeof changeCoachPlan>>;
  try {
    result = await changeCoachPlan(user.id, parsed.data.plan);
  } catch (err) {
    log.error("change_plan_failed", { coachId: user.id, plan: parsed.data.plan, err, ...providerErrorFields(err) });
    return serverError("Could not change your plan. Please try again.");
  }

  if (!result.ok) {
    if (result.error === "no_active_subscription") {
      return apiError(409, "Start a plan first — choose one to begin your subscription.", { code: result.error });
    }
    if (result.error === "same_plan") {
      return apiError(409, "You're already on that plan.", { code: result.error });
    }
    if (result.error === "over_client_limit") {
      return apiError(
        409,
        `You have ${result.activeClients} active clients — the ${parsed.data.plan} plan covers ${result.limit}. Disconnect clients to get under the limit before downgrading.`,
        { code: result.error },
      );
    }
    return apiError(503, "Plan changes aren't available right now.", { code: result.error });
  }

  log.info("coach_plan_change_requested", { coachId: user.id, plan: parsed.data.plan });
  return NextResponse.json({ ok: true });
}
