/**
 * The single "headline budget figure" for a user, resolved per budget method.
 *
 * The legacy per-category `budgets` table is only populated for the
 * three-bucket / Plan-Ahead method (and legacy classic budgeters); every other
 * method stores its structure in `budget_setup.method_data` + per-method
 * tables. Summing `budgets` for an arbitrary user therefore returns $0 for
 * method users — which is how the mid-month nudge shipped "$X spent out of your
 * $0 budget" (2026-06-24). Any surface that wants to name a user's monthly
 * budget in a single number MUST resolve it through here instead of reading
 * `budgets`. The figure comes from the setup's method_data (effective income
 * already overlaid by dbGetBudgetSetup), so no extra per-method queries:
 *   - pay_yourself_first → available-to-spend (income − savings target)
 *   - envelope           → funded total
 *   - zero_based         → income assigned to categories
 *   - plan_ahead         → fixed + day-to-day + sinking
 *   - fifty_thirty_twenty→ spendable (needs + wants) share of income
 *   - custom / no setup  → no single sensible figure (`known: false`)
 *
 * `known: false` is the "no meaningful budget" signal — callers should fall
 * back to a figure-free message or suppress the surface entirely rather than
 * render a misleading $0.
 */

import type { BudgetSetupRow } from "@/lib/budget-methods/setup";

export interface MethodBudget {
  budgetedCents: number;
  /** budgetedCents is a meaningful headline figure for this method. */
  known:         boolean;
  /** Method-appropriate noun ("budget", "available to spend", …). */
  noun:          string;
}

export function methodBudget(setup: BudgetSetupRow | null): MethodBudget {
  if (!setup || !setup.completedAt) return { budgetedCents: 0, known: false, noun: "budget" };
  switch (setup.budgetMethod) {
    case "pay_yourself_first": {
      const c = setup.payYourselfFirstData.available_to_spend_cents;
      return { budgetedCents: c, known: c > 0, noun: "available to spend" };
    }
    case "envelope": {
      const c = setup.envelopeData.funded_total_cents;
      return { budgetedCents: c, known: c > 0, noun: "funded across your envelopes" };
    }
    case "zero_based": {
      const c = setup.zeroBasedData.income_assigned_cents;
      return { budgetedCents: c, known: c > 0, noun: "assigned budget" };
    }
    case "plan_ahead": {
      const md = setup.methodData;
      const c = md.fixed_total_cents + md.daytoday_budget_cents + md.sinking_total_cents;
      return { budgetedCents: c, known: c > 0, noun: "budget" };
    }
    case "fifty_thirty_twenty": {
      const income = setup.monthlyIncomeCents ?? 0;
      const md = setup.fiftyThirtyTwentyData;
      const c = Math.round((income * (md.needs_target_pct + md.wants_target_pct)) / 100);
      return { budgetedCents: c, known: c > 0, noun: "spending budget" };
    }
    // Custom buckets are coach-defined and may include savings/transfer
    // targets, so total income isn't a safe "spend budget" — no single figure.
    default:
      return { budgetedCents: 0, known: false, noun: "budget" };
  }
}
