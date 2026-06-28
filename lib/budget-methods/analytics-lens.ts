/**
 * Method lens for /app/analytics (+ the mobile analytics screen via
 * GET /api/analytics/method-lens) — a current-month, method-shaped view of
 * spending that the generic category charts can't express:
 *
 *   • fifty_thirty_twenty — actual vs target per needs/wants/savings bucket
 *     (THE adherence view; the method is the ratio).
 *   • plan_ahead — fixed vs day-to-day actuals against the bucket plan
 *     (merchant-match inference, same as the coach dashboard).
 *   • pay_yourself_first — savings target + spent vs available-to-spend
 *     (the one number the method cares about).
 *   • zero_based / custom — null BY DESIGN: their method dashboards already
 *     itemize spend per category/bucket; a second per-bucket chart on
 *     analytics would duplicate that surface.
 *
 * Read-only, current month, budget-owner-scoped (Gap 2). Never runs the AI
 * mapping pass — analytics is a reporting surface; unmapped 50/30/20 spend
 * shows as unmappedCents instead of triggering inference.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope } from "@/lib/household";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { computeFiftyThirtyTwentySpendForUsers, mergeFiftyThirtyTwentySpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { computeMonthActualsForUsers } from "@/lib/budget-methods/setup";
import { computePayYourselfFirstActivityForUsers, mergePayYourselfFirstActivity } from "@/lib/budget-methods/pay-yourself-first/setup";
import {
  BUDGET_METHOD_INFO,
  FIFTY_THIRTY_TWENTY_BUCKETS,
  fiftyThirtyTwentyTargetCents,
  type BudgetMethod,
  type FiftyThirtyTwentyBucket,
} from "@/lib/budget-methods/types";

export interface MethodLensBucket {
  bucket: FiftyThirtyTwentyBucket;
  targetPct: number;
  targetCents: number | null;
  actualCents: number;
  actualPct: number | null;
}

export interface MethodLens {
  method: BudgetMethod;
  methodName: string;
  /** fifty_thirty_twenty only. */
  buckets?: MethodLensBucket[];
  /** Current-month spend the AI/manual mapping hasn't placed yet (50/30/20). */
  unmappedCents?: number;
  /** plan_ahead only. */
  planAhead?: {
    fixedBudgetCents: number;
    daytodayBudgetCents: number;
    sinkingBudgetCents: number;
    fixedActualCents: number;
    daytodayActualCents: number;
  };
  /** pay_yourself_first only. */
  payYourselfFirst?: {
    savingsTargetCents: number;
    availableToSpendCents: number;
    spentCents: number;
  };
}

export async function computeMethodLens(
  env: CompoundEnv,
  userId: string,
): Promise<MethodLens | null> {
  const ctx = await getMethodPageContext(env, userId);
  const method = framedMethod(ctx);
  if (!method || !ctx.setup) return null;

  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  // Household partner view (Gap 2): the method structure/targets are the budget
  // owner's, but the spend lens sums the whole household (both spouses' own-
  // account transactions). Solo users/owners resolve to a single-member scope.
  const scope = await getHouseholdReadScope(userId, env);
  const base = { method, methodName: BUDGET_METHOD_INFO[method].name };

  switch (method) {
    case "fifty_thirty_twenty": {
      const spend = mergeFiftyThirtyTwentySpend([
        ...(await computeFiftyThirtyTwentySpendForUsers(scope.userIds, env, monthStart)).values(),
      ]);
      const income = ctx.setup.monthlyIncomeCents;
      const md = ctx.setup.fiftyThirtyTwentyData;
      const pctByBucket = {
        needs:   md.needs_target_pct,
        wants:   md.wants_target_pct,
        savings: md.savings_target_pct,
      } as const;
      return {
        ...base,
        buckets: FIFTY_THIRTY_TWENTY_BUCKETS.map((bucket) => {
          const actualCents = spend.spentByBucket[bucket];
          return {
            bucket,
            targetPct:   pctByBucket[bucket],
            targetCents: fiftyThirtyTwentyTargetCents(income, pctByBucket[bucket]),
            actualCents,
            actualPct: income !== null && income > 0
              ? Math.round((actualCents / income) * 100)
              : null,
          };
        }),
        unmappedCents: spend.unmapped.reduce((s, t) => s + t.amountCents, 0),
      };
    }

    case "plan_ahead": {
      // Fixed-bill merchants are per-user — gather both spouses' so each
      // member's actuals subtract their own fixed bills, then sum the household.
      const ph = scope.userIds.map(() => "?").join(",");
      const { results: bills } = await env.DB_CORE
        .prepare(`SELECT user_id, merchant_name FROM fixed_bills WHERE user_id IN (${ph})`)
        .bind(...scope.userIds)
        .all<{ user_id: string; merchant_name: string }>();
      const fixedByUser = new Map<string, string[]>(scope.userIds.map((uid) => [uid, []]));
      for (const b of bills ?? []) fixedByUser.get(b.user_id)?.push(b.merchant_name);
      const actualsMap = await computeMonthActualsForUsers(scope.userIds, fixedByUser, env, monthStart);
      let totalSpendCents = 0;
      let daytodayActualCents = 0;
      for (const a of actualsMap.values()) {
        totalSpendCents += a.totalSpendCents;
        daytodayActualCents += a.daytodayActualCents;
      }
      const d = ctx.setup.methodData;
      return {
        ...base,
        planAhead: {
          fixedBudgetCents:    d.fixed_total_cents,
          daytodayBudgetCents: d.daytoday_budget_cents,
          sinkingBudgetCents:  d.sinking_total_cents,
          fixedActualCents:    Math.max(0, totalSpendCents - daytodayActualCents),
          daytodayActualCents,
        },
      };
    }

    case "pay_yourself_first": {
      const activity = mergePayYourselfFirstActivity([
        ...(await computePayYourselfFirstActivityForUsers(scope.userIds, env, monthStart)).values(),
      ]);
      const d = ctx.setup.payYourselfFirstData;
      return {
        ...base,
        payYourselfFirst: {
          savingsTargetCents:    d.savings_target_cents,
          availableToSpendCents: d.available_to_spend_cents,
          spentCents:            activity.spentCents,
        },
      };
    }

    // Their method dashboards already itemize spend per category/bucket
    // (envelope included — per-envelope bars live on its own dashboard).
    case "zero_based":
    case "custom":
    case "envelope":
      return null;
  }
}
