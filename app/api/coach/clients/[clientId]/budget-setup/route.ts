/**
 * GET /api/coach/clients/[clientId]/budget-setup
 *
 * Method-aware read-only view of one client's budget-method setup (Sprint 1:
 * Plan Ahead) — fixed bills, day-to-day target vs. actual, sinking funds,
 * remainder, plus the coach's own last 3 session notes and the client's most
 * recent transaction date. The `planAhead` sub-object is present only when
 * the client's method is 'plan_ahead'; future methods add their own keys
 * without breaking this contract.
 *
 * Distinct from GET .../budget (the envelope-budget mirror). Read-only by
 * design — coaches never mutate client data.
 *
 * Gate: real active coach connection only (admin bypass refused, matching
 * the other coach mirrors). Access is logged to coach_access_log.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import {
  computeMonthActualsForUsers,
  dbGetBudgetSetup,
  dbListFixedBills,
  dbListSinkingFunds,
} from "@/lib/budget-methods/setup";
import {
  computeZeroBasedSpendForUsers,
  dbListZeroBasedCategories,
} from "@/lib/budget-methods/zero-based/setup";
import { BUDGET_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";
import { logger } from "@/lib/log";
import type { ClientBudgetSetupResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-budget-setup" });

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const env = await getEnvAsync();
    const setup = await dbGetBudgetSetup(env.DB_CORE, clientId);
    if (!setup) return notFound("No budget setup yet");

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    const [fixedBills, sinkingFunds, notes, connection] = await Promise.all([
      dbListFixedBills(env.DB_CORE, clientId),
      dbListSinkingFunds(env.DB_CORE, clientId),
      listSessionNotes(user.id, clientId, { limit: 3 }),
      env.DB_CORE
        .prepare(
          `SELECT budget_method FROM coach_connections
           WHERE customer_id = ? AND coach_id = ? AND status = 'active' LIMIT 1`,
        )
        .bind(clientId, user.id)
        .first<{ budget_method: string | null }>(),
    ]);

    const actuals = await computeMonthActualsForUsers(
      [clientId],
      new Map([[clientId, fixedBills.map((b) => b.merchantName)]]),
      env,
      monthStart,
    );
    const act = actuals.get(clientId) ?? { totalSpendCents: 0, daytodayActualCents: 0, lastTransactionAt: null };

    const rawOverride = connection?.budget_method ?? null;
    const methodOverride: BudgetMethod | null =
      rawOverride && (BUDGET_METHODS as readonly string[]).includes(rawOverride)
        ? (rawOverride as BudgetMethod)
        : null;

    const body: ClientBudgetSetupResponse = {
      method:             setup.budgetMethod,
      setupCompletedAt:   setup.completedAt,
      monthlyIncomeCents: setup.monthlyIncomeCents,
      methodOverride,
      recentSessionNotes: notes.map((n) => ({ date: n.session_date, text: n.note })),
      lastTransactionAt:  act.lastTransactionAt,
    };
    if (setup.budgetMethod === "plan_ahead") {
      const md = setup.methodData;
      body.planAhead = {
        fixedTotalCents:     md.fixed_total_cents,
        fixedBills: fixedBills.map((b) => ({
          merchantName: b.merchantName,
          amountCents:  b.amountCents,
          dueDay:       b.dueDay,
        })),
        daytodayBudgetCents: md.daytoday_budget_cents,
        daytodayActualCents: act.daytodayActualCents,
        sinkingTotalCents:   md.sinking_total_cents,
        sinkingFunds: sinkingFunds.map((f) => ({
          name:                     f.name,
          monthlyContributionCents: f.monthlyContributionCents,
          annualTargetCents:        f.annualTargetCents,
          savedToDateCents:         f.savedToDateCents,
        })),
        remainderCents: setup.monthlyIncomeCents !== null
          ? setup.monthlyIncomeCents - md.fixed_total_cents - md.daytoday_budget_cents - md.sinking_total_cents
          : null,
      };
    }
    if (setup.budgetMethod === "zero_based") {
      const [categories, spendMap] = await Promise.all([
        dbListZeroBasedCategories(env.DB_CORE, clientId),
        computeZeroBasedSpendForUsers([clientId], env, monthStart),
      ]);
      const spend = spendMap.get(clientId);
      const rows = categories.map((c) => ({
        id:          c.id,
        name:        c.name,
        group:       c.categoryGroup,
        budgetCents: c.monthlyBudgetCents,
        spentCents:  spend?.spentByCategory.get(c.id) ?? 0,
      }));
      body.zeroBased = {
        incomeAssignedCents:  categories.reduce((sum, c) => sum + c.monthlyBudgetCents, 0),
        categories:           rows,
        categoriesOverBudget: rows.filter((r) => r.spentCents > r.budgetCents).length,
      };
    }

    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "budget_setup.view",
      metadata:   { route: "api/coach/clients/[clientId]/budget-setup" },
    });
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}
