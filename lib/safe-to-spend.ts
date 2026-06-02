/**
 * "Safe to spend today" — the anchor metric.
 *
 * One number that answers: "If I spend $X today on non-essentials, will
 * I still be OK at the end of the month?" Computed as:
 *
 *   safeDaily = (totalBudgeted - totalSpentSoFar - upcomingBillsThisMonth)
 *               ÷ daysRemainingInMonth
 *
 * Where:
 *   - totalBudgeted          = sum of expense-category budgets this month
 *   - totalSpentSoFar        = sum of positive transactions in this month
 *                              (excluding system/transfer categories)
 *
 * IMPORTANT — caller contract: `totalSpentCents` MUST be pre-filtered to
 * exclude rows whose category has `kind='transfer'` (credit-card payments,
 * account-to-account transfers). This helper does no filtering itself —
 * it sums whatever the caller passes. Failing the contract inflates spend
 * and shrinks safe-to-spend, e.g. a $5k checking→savings transfer would
 * read as $5k of real spending. Use [[lib/categories/system]]'s
 * `getTransferCategoryIds` + `transferExclusionClause` at the query site.
 *   - upcomingBillsThisMonth = sum of recurring bills whose typical day
 *                              is >= today AND haven't been seen this month
 *   - daysRemainingInMonth   = max(1, lastDay - today + 1)
 *
 * Negative numbers are displayed as $0 + a warning state in the UI ("You
 * have no breathing room left — consider covering categories"). We never
 * lie and say "you have $X" when the math says zero.
 */

export interface SafeToSpendInput {
  /** Sum of expense-category budgets for the current month (cents). */
  totalBudgetedCents:  number;
  /** Sum of positive transactions in the current month. MUST be
   *  pre-filtered to exclude transfer-category rows (see file-level
   *  contract). This helper trusts the caller — no internal filtering. */
  totalSpentCents:     number;
  /** Sum of recurring bills due later this month that haven't been
   *  charged yet (cents). */
  upcomingBillsCents:  number;
  /** ISO date — current day. Defaults to today (UTC). */
  today?:              Date;
}

export interface SafeToSpendResult {
  /** Daily safe-to-spend (cents). Floored at 0. */
  dailyCents:         number;
  /** Total remaining for the month (cents). May be negative — surface
   *  in the UI as a warning. */
  remainingCents:     number;
  /** Days remaining in the month including today. Always >= 1. */
  daysRemaining:      number;
  /** True when remainingCents <= 0 — the UI should show a warning state. */
  overspent:          boolean;
}

export function computeSafeToSpend(input: SafeToSpendInput): SafeToSpendResult {
  const now      = input.today ?? new Date();
  const year     = now.getUTCFullYear();
  const month    = now.getUTCMonth();
  const today    = now.getUTCDate();
  const lastDay  = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const daysRemaining = Math.max(1, lastDay - today + 1);

  const remainingCents = input.totalBudgetedCents
    - input.totalSpentCents
    - input.upcomingBillsCents;

  const dailyCents = remainingCents <= 0
    ? 0
    : Math.floor(remainingCents / daysRemaining);

  return {
    dailyCents,
    remainingCents,
    daysRemaining,
    overspent: remainingCents <= 0,
  };
}
