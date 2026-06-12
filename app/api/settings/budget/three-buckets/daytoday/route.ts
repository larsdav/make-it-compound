/**
 * POST /api/settings/budget/three-buckets/daytoday — post-setup edit of the Plan
 * Ahead day-to-day spending target (Gap 13). Same write as the onboarding
 * route, but audited as a settings edit and gated on an existing Plan Ahead
 * setup (this never creates or re-points a setup row).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.plan-ahead.daytoday" });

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
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "plan_ahead") {
      return apiError(409, "No Three Buckets budget to edit", { code: "method_mismatch" });
    }

    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "plan_ahead",
      methodData:   { daytoday_budget_cents: parsed.data.daytodayBudgetCents },
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_settings.daytoday_updated",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { daytodayBudgetCents: parsed.data.daytodayBudgetCents },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
