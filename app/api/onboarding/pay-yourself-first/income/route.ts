/**
 * POST /api/onboarding/pay-yourself-first/income — PYF setup, screen 2.
 *
 * Body: { monthlyIncomeCents } — monthly take-home income the savings target
 * is measured against. Upserts budget_setup with
 * budget_method='pay_yourself_first'. If a savings target was already saved
 * (back-navigation), its derived values are RECOMPUTED here against the new
 * income — derived values are never trusted stale (CLAUDE.md rule).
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
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { payYourselfFirstTargetCents } from "@/lib/budget-methods/types";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.onboarding.pay-yourself-first.income" });

const bodySchema = z.object({
  monthlyIncomeCents: z.number().int().min(1).max(1_000_000_00),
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
  const income = parsed.data.monthlyIncomeCents;

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    // Recompute the stored derived values when a target already exists —
    // an income edit must never leave a stale available-to-spend behind.
    const existing = await dbGetBudgetSetup(core, user.id);
    const md = existing?.budgetMethod === "pay_yourself_first" ? existing.payYourselfFirstData : null;
    const hasTarget = !!md && md.savings_target_value > 0;
    const targetCents = hasTarget
      ? payYourselfFirstTargetCents(income, md.savings_target_type, md.savings_target_value)
      : null;

    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod:       "pay_yourself_first",
      monthlyIncomeCents: income,
      ...(hasTarget && targetCents !== null
        ? {
            methodData: {
              savings_target_cents:     targetCents,
              available_to_spend_cents: income - targetCents,
            },
          }
        : {}),
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.income.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { method: "pay_yourself_first", monthlyIncomeCents: income },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "pay_yourself_first", step: 1, step_name: "income",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
