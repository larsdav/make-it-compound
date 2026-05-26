/**
 * Earmarked-money rollup.
 *
 * "Discretionary remaining" on a budget isn't `income − spending`. That math
 * silently treats every dollar still sitting in checking as free. In reality,
 * a chunk of it is already promised: planned monthly progress toward each
 * active goal (Emergency Fund, vacation, house down-payment, etc).
 *
 * This helper derives those commitments from the existing `goals` table —
 * no new schema, no monthly_contribution_cents column needed:
 *
 *   • For a goal with a target_date  → required_monthly = ceil((target − current) / months_remaining)
 *   • For a goal with no target_date → 0 (no implicit deadline, no implicit commitment)
 *
 * The same `projectGoal()` helper already used on /app/goals does this math;
 * we wrap it for the budget side so the dashboard and budget page can render
 * a single source of truth for "earmarked vs discretionary."
 *
 * Drawdown-aware: if a goal's current_amount is below its target AND the
 * deadline hasn't shifted, required_monthly automatically spikes — exactly
 * what you want after a $5k emergency-fund withdrawal. The user immediately
 * sees that their normal $800/mo replenishment isn't enough to hit the
 * original date.
 */

import { projectGoal } from "@/lib/goals";

export interface GoalInput {
  id:                     string;
  name:                   string;
  type:                   string;
  targetAmountCents:      number;
  currentAmountCents:     number;
  targetDate:             string | null;
}

export interface EarmarkedGoal {
  goalId:          string;
  name:            string;
  type:            string;
  monthlyCents:    number;
  remainingCents:  number;
  monthsRemaining: number | null;
  /** True when target_amount > current AND there's a deadline that's getting tight. */
  underfunded:     boolean;
}

export interface EarmarkedRollup {
  totalMonthlyCents: number;
  perGoal:           EarmarkedGoal[];
  underfundedCount:  number;
}

export function computeEarmarked(goals: GoalInput[]): EarmarkedRollup {
  const perGoal: EarmarkedGoal[] = goals.map((g) => {
    const projection = projectGoal({
      targetCents:        g.targetAmountCents,
      currentCents:       g.currentAmountCents,
      targetDate:         g.targetDate,
      recentMonthlyCents: 0,    // not needed for required-monthly math
    });
    const remainingCents = Math.max(g.targetAmountCents - g.currentAmountCents, 0);
    // monthlyCents = the user's monthly commitment to this goal.
    // - When there's a deadline (monthsRemaining > 0), it's the required monthly.
    // - Without a deadline, we don't infer a commitment — could be a "someday"
    //   goal. The user is free to manually contribute; we just don't reserve
    //   budget for it.
    const monthlyCents = projection.monthsRemaining && projection.monthsRemaining > 0
      ? projection.requiredMonthly
      : 0;
    return {
      goalId:          g.id,
      name:            g.name,
      type:            g.type,
      monthlyCents,
      remainingCents,
      monthsRemaining: projection.monthsRemaining,
      underfunded:     remainingCents > 0 && projection.monthsRemaining !== null && projection.monthsRemaining <= 3,
    };
  });

  const totalMonthlyCents = perGoal.reduce((sum, g) => sum + g.monthlyCents, 0);
  const underfundedCount  = perGoal.filter((g) => g.underfunded).length;

  return { totalMonthlyCents, perGoal, underfundedCount };
}

/**
 * "Truly discretionary" math used by the dashboard. Inputs are typically:
 *   • incomeCents       — monthly_income_cents from profile(s)
 *   • budgetedCents     — sum of expense-budget amounts for the month
 *   • spentCents        — sum of actual spending (transfer-excluded, see lib/categories/system)
 *   • earmarkedCents    — totalMonthlyCents from computeEarmarked()
 *
 * Returns the cash that's genuinely free to redirect this month.
 */
export function computeDiscretionary(input: {
  incomeCents:      number;
  budgetedCents:    number;
  earmarkedCents:   number;
  spentCents:       number;
}): { discretionaryCents: number; committedCents: number } {
  // Committed = anything we've allocated (categories) or promised (goals).
  // Spend within budgeted categories doesn't reduce "discretionary" again —
  // that money was already removed when budgeted. Overspend DOES reduce it.
  const overspend = Math.max(input.spentCents - input.budgetedCents, 0);
  const committedCents = input.budgetedCents + input.earmarkedCents + overspend;
  const discretionaryCents = Math.max(input.incomeCents - committedCents, 0);
  return { discretionaryCents, committedCents };
}
