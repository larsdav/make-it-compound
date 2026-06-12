/**
 * Plan-ahead ↔ bill-calendar cross-link: how much of the user's DETECTED
 * recurring bills the fixed-bills bucket actually covers. Surfaced on
 * /app/bills (web band) and GET /api/bills (`planAheadCoverage`, mobile)
 * so a new subscription that isn't in the plan gets noticed instead of
 * silently eating the day-to-day bucket.
 *
 * Matching is by normalized merchant — identical to the dashboards'
 * fixed-vs-day-to-day inference (lib/budget-methods/mapping.ts), so this
 * band can never disagree with the method's own screens. Null for every
 * method except a completed plan_ahead setup.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { recurringMonthlyEquivalentCents } from "@/lib/recurring";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";

export interface PlanAheadBillsCoverage {
  /** The plan's fixed-bills bucket total (method_data). */
  fixedBucketCents: number;
  /** Detected active bills whose merchant matches a fixed_bills row. */
  coveredCount: number;
  /** Detected active bills NOT in the plan, largest monthly cost first. */
  uncovered: { merchant: string; monthlyCents: number }[];
  uncoveredMonthlyCents: number;
}

export async function computePlanAheadBillsCoverage(
  env: CompoundEnv,
  userId: string,
  activeBills: {
    merchant: string;
    typicalCents: number;
    expectedCents: number | null;
    frequencyMonths: number;
    frequencyDays: number | null;
  }[],
): Promise<PlanAheadBillsCoverage | null> {
  const ctx = await getMethodPageContext(env, userId);
  if (framedMethod(ctx) !== "plan_ahead" || !ctx.setup) return null;

  const { results } = await env.DB_CORE
    .prepare("SELECT merchant_name FROM fixed_bills WHERE user_id = ?")
    .bind(ctx.budgetOwnerId)
    .all<{ merchant_name: string }>();
  const fixedMerchants = new Set(
    (results ?? []).map((r) => normalizeMerchant(r.merchant_name)).filter(Boolean),
  );

  let coveredCount = 0;
  const uncovered: { merchant: string; monthlyCents: number }[] = [];
  for (const b of activeBills) {
    if (fixedMerchants.has(normalizeMerchant(b.merchant))) {
      coveredCount += 1;
    } else {
      uncovered.push({ merchant: b.merchant, monthlyCents: recurringMonthlyEquivalentCents(b) });
    }
  }
  uncovered.sort((a, b) => b.monthlyCents - a.monthlyCents);

  return {
    fixedBucketCents: ctx.setup.methodData.fixed_total_cents,
    coveredCount,
    uncovered,
    uncoveredMonthlyCents: uncovered.reduce((s, u) => s + u.monthlyCents, 0),
  };
}
