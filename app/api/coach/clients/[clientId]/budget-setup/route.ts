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
import { computeFiftyThirtyTwentySpendForUsers, emptyBucketSpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { buildCustomMonthSummary } from "@/lib/budget-methods/custom/summary";
import { buildEnvelopeMonthOverview } from "@/lib/budget-methods/envelope/setup";
import {
  computePayYourselfFirstActivityForUsers,
  dbListOpenFlaggedTransactions,
  detectSavingsTransferForUsers,
} from "@/lib/budget-methods/pay-yourself-first/setup";
import {
  BUDGET_METHODS,
  FIFTY_THIRTY_TWENTY_BUCKETS,
  fiftyThirtyTwentyTargetCents,
  type BudgetMethod,
} from "@/lib/budget-methods/types";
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
    if (setup.budgetMethod === "fifty_thirty_twenty") {
      const spend = (await computeFiftyThirtyTwentySpendForUsers([clientId], env, monthStart)).get(clientId);
      const spent = spend?.spentByBucket ?? emptyBucketSpend();
      const md = setup.fiftyThirtyTwentyData;
      const income = setup.monthlyIncomeCents;
      const targetPct = { needs: md.needs_target_pct, wants: md.wants_target_pct, savings: md.savings_target_pct };
      body.fiftyThirtyTwenty = {
        buckets: FIFTY_THIRTY_TWENTY_BUCKETS.map((bucket) => ({
          bucket,
          targetPct:   targetPct[bucket],
          targetCents: fiftyThirtyTwentyTargetCents(income, targetPct[bucket]),
          actualCents: spent[bucket],
          actualPct: income !== null && income > 0
            ? Math.round((spent[bucket] / income) * 100)
            : null,
        })),
        unmappedCount: spend?.unmapped.length ?? 0,
      };
    }
    if (setup.budgetMethod === "pay_yourself_first") {
      const md = setup.payYourselfFirstData;
      const income = setup.monthlyIncomeCents;
      const prevMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
        .toISOString().slice(0, 10);
      const targetMap = new Map([[clientId, md.savings_target_cents]]);
      const [activityMap, transferMap, prevTransferMap, flagged] = await Promise.all([
        computePayYourselfFirstActivityForUsers([clientId], env, monthStart),
        detectSavingsTransferForUsers([clientId], env, monthStart, targetMap),
        detectSavingsTransferForUsers([clientId], env, prevMonthStart, targetMap),
        dbListOpenFlaggedTransactions(env, clientId),
      ]);
      const activity = activityMap.get(clientId);
      const transfer = transferMap.get(clientId) ?? { status: "untrackable" as const, detectedDate: null, detectedAmountCents: null };

      // Coaching cue (Sprint 6): 60+ days on PYF AND the savings transfer
      // detected 2 months in a row — a good moment to graduate the client
      // to a more structured method.
      const setupAgeMs = Date.now() - Date.parse(setup.createdAt);
      const upgradeCue =
        !!setup.completedAt &&
        Number.isFinite(setupAgeMs) &&
        setupAgeMs >= 60 * 86_400_000 &&
        transfer.status === "detected" &&
        prevTransferMap.get(clientId)?.status === "detected";

      body.payYourselfFirst = {
        savingsTargetType:     md.savings_target_type,
        savingsTargetValue:    md.savings_target_value,
        savingsTargetCents:    md.savings_target_cents,
        savingsTargetPct: income !== null && income > 0
          ? Math.round((md.savings_target_cents / income) * 100)
          : null,
        availableToSpendCents: md.available_to_spend_cents,
        spentThisMonthCents:   activity?.spentCents ?? 0,
        transferStatus:        transfer.status,
        transferDetectedDate:  transfer.detectedDate,
        flaggedTransactions: flagged.map((f) => ({
          transactionId: f.transactionId,
          merchant:      f.merchant,
          amountCents:   f.amountCents,
          date:          f.date,
          flaggedAt:     f.flaggedAt,
        })),
        upgradeCue,
      };
    }
    if (setup.budgetMethod === "envelope") {
      // Derived live (lazy roll included) via the same builder as the roster
      // — never a persisted balance, per the envelope contract.
      const overview = await buildEnvelopeMonthOverview(env, clientId, monthStart);
      body.envelope = {
        envelopes: overview.envelopes.map((e) => ({
          id:             e.id,
          name:           e.name,
          fundedCents:    e.fundedCents,
          carryInCents:   e.carryInCents,
          availableCents: e.availableCents,
          spentCents:     e.spentCents,
          remainingCents: e.remainingCents,
        })),
        fundedTotalCents:    overview.fundedTotalCents,
        carryInTotalCents:   overview.carryInTotalCents,
        spentThisMonthCents: overview.spentThisMonthCents,
        remainingTotalCents: overview.remainingTotalCents,
        unmappedCount:       overview.unmappedCount,
      };
    }
    if (setup.budgetMethod === "custom") {
      const summary = await buildCustomMonthSummary(env, clientId, monthStart);
      if (summary) {
        body.custom = {
          templateName:        summary.clientSetup.snapshot.name,
          templateDescription: summary.clientSetup.snapshot.description,
          buckets: summary.buckets.map((b) => ({
            id:                  b.bucket.id,
            name:                b.bucket.name,
            description:         b.bucket.description,
            targetType:          b.bucket.target_type,
            targetValue:         b.bucket.target_value,
            exampleTransactions: b.bucket.example_transactions,
            colorRamp:           b.bucket.color_ramp,
            sortOrder:           b.bucket.sort_order,
            archived:            b.bucket.archived,
            targetCents:         b.targetCents,
            actualCents:         b.actualCents,
          })),
          unmappedCount: summary.spend.unmapped.length,
        };
      }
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
