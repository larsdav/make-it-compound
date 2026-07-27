import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { storeBilledGuard } from "@/lib/billing/store-billed-guard";
import { changeConsumerPlan } from "@/lib/billing/consumer";
import { providerErrorFields } from "@/lib/billing";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.change-plan" });

const BodySchema = z
  .object({
    plan: z.enum(["monthly", "annual"]).optional(),
    tier: z.enum(["base", "plus"]).optional(),
  })
  // At least one axis must be specified — an empty body has nothing to change.
  .refine((b) => b.plan !== undefined || b.tier !== undefined, {
    message: "Specify a plan or tier to change.",
  });

/**
 * POST /api/billing/change-plan
 *
 * Switches the authenticated user's consumer plan/tier IN PLACE on their
 * existing subscription via the provider API — monthly↔annual (cycle) and/or
 * base↔Plus (feature tier). Paddle's customer portal can't self-serve plan
 * switches (it only offers cancel), and a tier upgrade MUST be an in-place
 * change (not a second checkout, which would create a duplicate subscription).
 * The resulting `subscription.updated` webhook writes the new plan/tier. Initial
 * plan selection (no live sub) uses checkout. Mirrors /api/coach/billing/change-plan.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Store-billed rows (0149) are managed in the app store, not via Paddle.
  const storeBilled = await storeBilledGuard(user.id);
  if (storeBilled) return storeBilled;

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("invalid_plan", parsed.error.issues);

  let result: Awaited<ReturnType<typeof changeConsumerPlan>>;
  try {
    result = await changeConsumerPlan(user.id, { plan: parsed.data.plan, tier: parsed.data.tier });
  } catch (err) {
    log.error("change_plan_failed", { userId: user.id, plan: parsed.data.plan, tier: parsed.data.tier, err, ...providerErrorFields(err) });
    return serverError("Could not change your plan. Please try again.");
  }

  if (!result.ok) {
    if (result.error === "no_active_subscription") {
      return apiError(409, "Start a plan first — subscribe to choose monthly or annual.", { code: result.error });
    }
    if (result.error === "same_plan") {
      return apiError(409, "You're already on that plan.", { code: result.error });
    }
    return apiError(503, "Plan changes aren't available right now.", { code: result.error });
  }

  log.info("consumer_plan_change_requested", { userId: user.id, plan: parsed.data.plan, tier: parsed.data.tier });
  return NextResponse.json({ ok: true });
}
