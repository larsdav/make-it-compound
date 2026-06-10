/**
 * Budget envelope math shared by web and mobile UI.
 *
 * Thresholds match the BudgetProgressBar contract:
 *   < 75% spent  → "under"   (brand primary)
 *   75–99%       → "warning" (amber)
 *   ≥ 100%       → "over"    (red)
 */

import type { BudgetStatus } from "../types/budget";

export const BUDGET_WARNING_THRESHOLD_PCT = 75;

/** Percent of the envelope used, as a number ≥ 0 (can exceed 100).
 *  A zero/negative budget with spending counts as fully used. */
export function calcPercentUsed(spentCents: number, budgetedCents: number): number {
  if (budgetedCents <= 0) return spentCents > 0 ? 100 : 0;
  return Math.max(0, (spentCents / budgetedCents) * 100);
}

export function getBudgetStatus(spentCents: number, budgetedCents: number): BudgetStatus {
  const pct = calcPercentUsed(spentCents, budgetedCents);
  if (pct >= 100) return "over";
  if (pct >= BUDGET_WARNING_THRESHOLD_PCT) return "warning";
  return "under";
}
