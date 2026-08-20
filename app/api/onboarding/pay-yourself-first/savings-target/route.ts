/**
 * POST /api/onboarding/pay-yourself-first/savings-target — PYF setup,
 * screen 3 (the core screen) + GET state for resume support.
 *
 * Body: { savings_target_type: 'fixed_amount' | 'percentage',
 *         savings_target_value: number }
 *   - fixed_amount: cents, > 0 and < monthly_income_cents (stable code
 *     `target_exceeds_income`)
 *   - percentage: integer 1–95; a percentage that rounds below $1 is floored
 *     at $1 (payYourselfFirstTargetCents)
 *
 * Income must already be saved (409 `income_missing`) — a percentage target
 * against null income is meaningless. Both derived values
 * (savings_target_cents, available_to_spend_cents) are computed HERE on
 * every save — never trusted stale.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { payYourselfFirstTargetCents, PYF_TARGET_TYPES } from "@/lib/budget-methods/types";
import {
  SAVINGS_BASES, availableToSpendCents, resolveSavingsBasisContext, type SavingsBasis,
} from "@/lib/budget-methods/savings-basis";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";
import type { PayYourselfFirstSetupStateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.onboarding.pay-yourself-first.savings-target" });

const bodySchema = z.object({
  savings_target_type:  z.enum(PYF_TARGET_TYPES),
  savings_target_value: z.number().int().min(1),
  /** Which income a PERCENTAGE target is a share of. Optional so existing
   *  clients keep the take-home meaning they were built against. */
  savings_target_basis: z.enum(SAVINGS_BASES).optional(),
});

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  try {
    const env = await getEnvAsync();
    const setup = await dbGetBudgetSetup(env.DB_CORE, user.id);
    const md = setup?.budgetMethod === "pay_yourself_first" ? setup.payYourselfFirstData : null;
    // No setup row yet (fresh entry into the flow): prefill the income step
    // from the household-summed profile take-home when set; either way tell
    // the flow when income is profile-synced so the input renders read-only.
    const profileTakeHome = setup ? null : await resolveProfileTakeHomeCents(env.DB_CORE, user.id);
    const body: PayYourselfFirstSetupStateResponse = {
      monthlyIncomeCents:      setup?.monthlyIncomeCents ?? profileTakeHome,
      incomeSyncedFromProfile: setup ? setup.incomeSource === "profile" : profileTakeHome !== null,
      savingsTarget: md && md.savings_target_value > 0
        ? {
            type:                  md.savings_target_type,
            value:                 md.savings_target_value,
            savingsTargetCents:    md.savings_target_cents,
            availableToSpendCents: md.available_to_spend_cents,
          }
        : null,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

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
  const { savings_target_type: targetType, savings_target_value: targetValue } = parsed.data;
  // A fixed dollar target is basis-free — it isn't a share of anything, so
  // storing 'gross' against one would be a meaningless (and misleading) flag.
  const basis: SavingsBasis = targetType === "percentage"
    ? (parsed.data.savings_target_basis ?? "take_home")
    : "take_home";

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    const income = setup?.monthlyIncomeCents ?? null;
    if (income === null) {
      // Edge case (specs): don't let a target land against null income —
      // the client redirects back to the income screen on this code.
      return apiError(409, "Add your monthly income first", { code: "income_missing" });
    }
    if (targetType === "percentage" && (targetValue < 1 || targetValue > 95)) {
      return apiError(400, "Pick a savings percentage between 1 and 95", { code: "target_invalid" });
    }
    if (targetType === "fixed_amount" && targetValue >= income) {
      return apiError(400, "Your savings target can't exceed your income", { code: "target_exceeds_income" });
    }

    // On the gross basis the percentage is a share of DECLARED GROSS, and the
    // employee's own deferrals already cover part of it — so only the remainder
    // is subtracted from take-home. `resolveSavingsBasisContext` falls back to
    // take-home (reporting `grossMissing`) when no gross is declared, rather
    // than resolving a target of "25% of nothing" to $0.
    const basisCtx = await resolveSavingsBasisContext(user.id, env, basis, income);
    if (basis === "gross" && basisCtx.grossMissing) {
      return apiError(409, "Add your gross (pre-tax) pay in Settings before setting a target as a share of gross", {
        code: "gross_income_missing",
      });
    }
    const targetCents = payYourselfFirstTargetCents(basisCtx.basisIncomeCents, targetType, targetValue)!;
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "pay_yourself_first",
      methodData: {
        savings_target_type:      targetType,
        savings_target_value:     targetValue,
        savings_target_basis:     basis,
        savings_target_cents:     targetCents,
        available_to_spend_cents: availableToSpendCents(income, targetCents, basisCtx.pretaxOwnCents),
      },
    });

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.pyf_target_saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { targetType, targetValue, savingsTargetCents: targetCents },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "pay_yourself_first", step: 2, step_name: "savings_target",
    });
    // Always emitted as a percentage so fixed and percentage targets stay
    // comparable in dashboards.
    trackEvent(env, "pyf.target_set", {
      user_id:     user.id,
      target_type: targetType,
      target_pct: targetType === "percentage"
        ? targetValue
        : Math.round((targetCents / income) * 100),
    });

    await flushBookmark(core);
    return NextResponse.json({
      saved: true,
      savingsTargetCents:    targetCents,
      availableToSpendCents: income - targetCents,
    });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
