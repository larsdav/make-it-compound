/**
 * Month pace — the pure arithmetic behind "how is the month going?".
 *
 * Frames month-to-date spend against the monthly plan prorated to the days
 * elapsed, the same basis the weekly health score grades
 * ([[lib/health-score]] scoreWindowFor) — so the dashboard's instant feedback
 * and the Monday score can never tell two different stories. Informational
 * only: callers render the numbers, never advice.
 *
 * "Plan" is method-aware at the call site (methodBudget — available-to-spend
 * for PYF, assigned income for zero-based, funded total for envelope, …; the
 * legacy budgets-table total for classic). planCents = 0 means no plan is
 * known — pace fields that need one are null.
 */

export interface MonthPaceInput {
  /** Month-to-date spend in cents (transfer-excluded, same as the hero). */
  spentCents:  number;
  /** Monthly plan ceiling in cents. 0 = unknown/no plan. */
  planCents:   number;
  /** What the plan is called in the user's method ("budget", "available to spend", …). */
  planNoun?:   string;
  /** Day of month today (1-based, profile timezone). */
  daysElapsed: number;
  daysInMonth: number;
}

export interface MonthPace {
  daysElapsed: number;
  daysInMonth: number;
  /** Days left including today, floored at 1. */
  daysLeft:    number;
  spentCents:  number;
  planCents:   number;
  planNoun:    string;
  /** Plan prorated to today: plan × daysElapsed / daysInMonth. Null without a plan. */
  pacePlanCents:  number | null;
  /** spent − pacePlan; positive = over pace. Null without a plan. */
  paceDeltaCents: number | null;
  /** What's left of the whole month's plan (may be negative). Null without a plan. */
  remainingCents: number | null;
  /** Even daily spend that lands exactly on plan: remaining / daysLeft, floored
   *  at 0. Null without a plan. */
  perDayToStayOnPlanCents: number | null;
  /** Fraction of the month elapsed, 0–100 int. */
  monthElapsedPct: number;
  /** Fraction of the plan spent, 0–100+ int. Null without a plan. */
  planUsedPct: number | null;
}

export function computeMonthPace(input: MonthPaceInput): MonthPace {
  const daysInMonth = Math.max(1, input.daysInMonth);
  const daysElapsed = Math.min(Math.max(1, input.daysElapsed), daysInMonth);
  const daysLeft    = Math.max(1, daysInMonth - daysElapsed + 1);
  const hasPlan     = input.planCents > 0;

  const pacePlanCents  = hasPlan ? Math.round((input.planCents * daysElapsed) / daysInMonth) : null;
  const remainingCents = hasPlan ? input.planCents - input.spentCents : null;

  return {
    daysElapsed,
    daysInMonth,
    daysLeft,
    spentCents: input.spentCents,
    planCents:  input.planCents,
    planNoun:   input.planNoun ?? "budget",
    pacePlanCents,
    paceDeltaCents: pacePlanCents !== null ? input.spentCents - pacePlanCents : null,
    remainingCents,
    perDayToStayOnPlanCents:
      remainingCents !== null ? Math.max(0, Math.round(remainingCents / daysLeft)) : null,
    monthElapsedPct: Math.round((daysElapsed / daysInMonth) * 100),
    planUsedPct: hasPlan ? Math.round((input.spentCents / input.planCents) * 100) : null,
  };
}
