/**
 * POST /api/onboarding/daytoday-budget — Plan Ahead setup, screen 3.
 *
 * Body: { daytodayBudgetCents: number } — the user's chosen monthly
 * day-to-day spending target. Upserts budget_setup
 * (method_data.daytoday_budget_cents).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.onboarding.daytoday-budget" });

const bodySchema = z.object({
  daytodayBudgetCents: z.number().int().min(0).max(1_000_000_00),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  // Household partners follow the owner's budget and can't modify its setup
  // (Gap 2) — stable code `owner_only`.
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "plan_ahead",
      methodData:   { daytoday_budget_cents: parsed.data.daytodayBudgetCents },
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.daytoday.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { daytodayBudgetCents: parsed.data.daytodayBudgetCents },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "plan_ahead", step: 2, step_name: "daytoday_budget",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
