/**
 * Pure split math for the public 50/30/20 calculator
 * (/tools/50-30-20-calculator). No imports, no side effects — shared by the
 * client component and unit tests.
 *
 * Rounding contract: needs and wants are each rounded to the cent; savings is
 * the exact remainder (income − needs − wants, re-rounded to kill float
 * noise), so the three buckets ALWAYS sum to the entered income to the cent —
 * a breakdown that doesn't add back up reads as a bug to users.
 */

export interface FiftyThirtyTwentySplit {
  /** 50% — essentials: housing, groceries, utilities, insurance, minimum debt payments. */
  needs: number;
  /** 30% — flexible lifestyle spending. */
  wants: number;
  /** 20% — saving, investing, and debt payments beyond minimums. */
  savings: number;
}

function roundToCent(n: number): number {
  return Math.round(n * 100) / 100;
}

export function splitFiftyThirtyTwenty(monthlyIncome: number): FiftyThirtyTwentySplit {
  const income =
    Number.isFinite(monthlyIncome) && monthlyIncome > 0 ? roundToCent(monthlyIncome) : 0;

  const needs = roundToCent(income * 0.5);
  const wants = roundToCent(income * 0.3);
  const savings = roundToCent(income - needs - wants);

  return { needs, wants, savings };
}
