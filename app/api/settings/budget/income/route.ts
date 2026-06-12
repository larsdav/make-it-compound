/**
 * PATCH /api/settings/budget/income — post-setup income update (Gap 13).
 *
 * Body: { monthlyIncomeCents } — must be > 0 (stable code `income_invalid`).
 * Updates budget_setup.monthly_income_cents and recomputes the method's
 * derived values:
 *   • PYF — savings_target_cents (when percentage) + available_to_spend_cents
 *     are stored derived values, recomputed on every save.
 *   • 50/30/20 — dollar targets derive from income at READ time (never
 *     persisted), nothing to recompute.
 *   • Plan Ahead / zero-based — category/bucket amounts are user-set dollars;
 *     only the income (and therefore the remaining/unassigned display) moves.
 *     The zero-based client shows a "review your categories" hint after save.
 *   • Envelope — funding amounts are user-set dollars; the stored
 *     unfunded_income_cents rollup is recomputed from the new income.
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
import { refreshEnvelopeRollup } from "@/lib/budget-methods/envelope/setup";
import { payYourselfFirstTargetCents } from "@/lib/budget-methods/types";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.income" });

const bodySchema = z.object({
  monthlyIncomeCents: z.number().int().max(10_000_000_00),
});

export async function PATCH(req: NextRequest) {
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
  if (parsed.data.monthlyIncomeCents <= 0) {
    return apiError(400, "Income must be greater than $0", { code: "income_invalid" });
  }

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup) {
      return apiError(409, "Set up a budget before editing its targets", { code: "setup_missing" });
    }
    // When the (household-summed) profile take-home is set it is the source
    // of truth — a setup-income write would be silently shadowed at read
    // time. Stable code `income_synced`; the UI routes to Settings instead.
    if (setup.incomeSource === "profile") {
      return apiError(409, "Your budget income is synced from the take-home income on your profile — update it in Settings", { code: "income_synced" });
    }

    const incomeCents = parsed.data.monthlyIncomeCents;
    if (setup.budgetMethod === "pay_yourself_first") {
      const pyf = setup.payYourselfFirstData;
      const targetCents =
        payYourselfFirstTargetCents(incomeCents, pyf.savings_target_type, pyf.savings_target_value)
          ?? pyf.savings_target_cents;
      await dbUpsertBudgetSetup(core, user.id, {
        budgetMethod:       setup.budgetMethod,
        monthlyIncomeCents: incomeCents,
        methodData: {
          savings_target_cents:     targetCents,
          available_to_spend_cents: incomeCents - targetCents,
        },
      });
    } else {
      await dbUpsertBudgetSetup(core, user.id, {
        budgetMethod:       setup.budgetMethod,
        monthlyIncomeCents: incomeCents,
      });
      // Envelope keeps a stored unfunded_income_cents rollup (= income −
      // Σ funding) — recompute it with the new income (PYF rule: derived
      // values are recomputed on every save, never trusted stale).
      if (setup.budgetMethod === "envelope") {
        await refreshEnvelopeRollup(core, user.id, incomeCents);
      }
    }

    void auditAction({
      userId:       user.id,
      action:       "budget_settings.income_updated",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { method: setup.budgetMethod, monthlyIncomeCents: incomeCents },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, monthlyIncomeCents: incomeCents });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
