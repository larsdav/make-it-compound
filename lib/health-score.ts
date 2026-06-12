/**
 * Budget Health Score — pure compute layer.
 *
 * Score is 0–100, broken into four sub-scores (each 0–25):
 *   1. spendingVsBudget    — actual vs. budgeted (closer = better)
 *   2. savingsRate         — REAL savings rate: surplus + pre-paycheck saving
 *                            (401k/match/HSA), on the same FIRE-or-true-gross
 *                            basis as the analytics card ([[lib/savings-rate]])
 *   3. categoryConsistency — under-budget in top 3 categories
 *   4. engagement          — logins + manual actions this week
 *
 * Caller (the weekly cron) is responsible for fetching the inputs and
 * persisting the result. This module is pure so it can be unit-tested
 * without D1 access.
 */

import { savingsRateBasis } from "@/lib/savings-rate";

export interface ScoreInputs {
  /** Monthly take-home in cents. 0 = unknown. */
  monthlyTakeHomeCents: number;
  /** Spend last 7 days in cents. */
  spentCents: number;
  /** Sum of category budgets (one-week pro-rated) in cents. */
  budgetedCents: number;
  /** Per-category breakdown for the top 3, in cents — actual vs. budgeted. */
  topCategories: Array<{ name: string; spent: number; budgeted: number }>;
  /** Did the user log in this week? */
  loggedIn: boolean;
  /** Did the user make a manual action (budget edit, goal update, etc.) */
  manualAction: boolean;
  /** Declared MONTHLY pre-paycheck saving, household-summed. Optional — absent
   *  (or all-zero) keeps the legacy net-only savings sub-score unchanged. Folded
   *  into the savings factor so a user saving heavily pre-tax isn't scored as if
   *  they save nothing. See [[lib/savings/pretax]]. */
  pretax401kCents?: number;
  pretaxMatchCents?: number;
  pretaxHsaCents?: number;
  /** Declared MONTHLY gross, household-summed. When present and consistent,
   *  switches the savings factor to a true "% of gross" (taxes in the denom). */
  grossIncomeCents?: number | null;
  /** Pay Yourself First view (method-aware scoring, 2026-06-12). When
   *  present, the categoryConsistency sub-score is replaced by the savings-
   *  transfer signal — PYF has no category budgets, so scoring envelope
   *  adherence would grade the user on a thing their method says not to do.
   *  Detection is best-effort (specs/budget-methods.md): 'detected' earns
   *  full marks; 'not_detected' and 'untrackable' are NEUTRAL, never a
   *  penalty — a non-detected transfer is "not yet recorded", not "not
   *  done". The caller also passes budgetedCents = available-to-spend/4 so
   *  spendingVsBudget grades spend against the method's own ceiling. */
  payYourselfFirst?: {
    transferStatus: "detected" | "not_detected" | "untrackable";
  };
}

export interface ScoreComponents {
  spendingVsBudget:    number;
  savingsRate:         number;
  categoryConsistency: number;
  engagement:          number;
}

export interface ScoreResult {
  score:      number;
  components: ScoreComponents;
}

function scoreSpending(spent: number, budgeted: number): number {
  if (budgeted <= 0) return 12; // unknown — neutral
  const overshoot = (spent - budgeted) / budgeted; // signed
  // Forgiving curve: a 10% overshoot still earns full marks (budgets are
  // estimates, not tripwires), and even a heavy overshoot keeps a 5-pt floor
  // rather than cratering to zero — staying engaged is still worth something.
  if (overshoot <= 0.10) return 25;
  if (overshoot >= 0.40) return 5;
  // Linear scale 10%→25, 40%→5
  return Math.round(25 - ((overshoot - 0.10) / 0.30) * 20);
}

/**
 * Savings sub-score on the REAL rate (the analytics card's basis), period-matched
 * to the score's weekly window: monthly figures are pro-rated /4 exactly like
 * take-home and budgets elsewhere in this module. With no pre-tax/gross provided
 * this reduces to the legacy net rate `(takeHome − spent) / takeHome`, so
 * existing scores are unchanged. 20% real rate tops out the factor.
 */
function scoreSavings(input: ScoreInputs): number {
  const weeklyTakeHome = input.monthlyTakeHomeCents / 4;
  const basis = savingsRateBasis({
    takeHomeCents:    weeklyTakeHome,
    cashSavedCents:   weeklyTakeHome - input.spentCents,
    four01kCents:     (input.pretax401kCents ?? 0) / 4,
    matchCents:       (input.pretaxMatchCents ?? 0) / 4,
    hsaCents:         (input.pretaxHsaCents ?? 0) / 4,
    grossIncomeCents: input.grossIncomeCents != null ? input.grossIncomeCents / 4 : null,
  });
  if (basis.incomeCents <= 0) return 12; // unknown — neutral
  const rate = basis.savedCents / basis.incomeCents;
  if (rate >= 0.20) return 25;
  if (rate <= 0)    return 0;
  return Math.round((rate / 0.20) * 25);
}

function scoreCategory(
  cats: ScoreInputs["topCategories"],
): number {
  const top = cats.slice(0, 3).filter((c) => c.budgeted > 0);
  if (top.length === 0) return 12; // unknown — neutral
  let pts = 0;
  for (const c of top) {
    // Partial credit instead of all-or-nothing: under budget earns full marks,
    // a narrow overshoot still earns most of them, and even a clear overshoot
    // keeps a small floor so one bad category doesn't zero the whole factor.
    if (c.spent <= c.budgeted)            pts += 8;
    else if (c.spent <= c.budgeted * 1.15) pts += 5;
    else                                   pts += 2;
  }
  // Top-out at 25 (3 cats all under = 24, so a tiny bonus for hitting all three).
  return top.length >= 3 && pts >= 24 ? 25 : pts;
}

function scoreEngagement(loggedIn: boolean, manual: boolean): number {
  if (manual) return 25;
  if (loggedIn) return 20;
  return 0;
}

/** PYF replacement for the category sub-score: the savings transfer landing
 *  is the method's whole adherence signal. Detected = full marks; everything
 *  else is neutral (best-effort detection must never punish). */
function scorePyfTransfer(status: "detected" | "not_detected" | "untrackable"): number {
  return status === "detected" ? 25 : 12;
}

export function computeHealthScore(input: ScoreInputs): ScoreResult {
  const components: ScoreComponents = {
    spendingVsBudget:    scoreSpending(input.spentCents, input.budgetedCents),
    savingsRate:         scoreSavings(input),
    categoryConsistency: input.payYourselfFirst
      ? scorePyfTransfer(input.payYourselfFirst.transferStatus)
      : scoreCategory(input.topCategories),
    engagement:          scoreEngagement(input.loggedIn, input.manualAction),
  };
  const score = Math.min(
    100,
    Math.max(
      0,
      components.spendingVsBudget +
        components.savingsRate +
        components.categoryConsistency +
        components.engagement,
    ),
  );
  return { score, components };
}

export function narrativeBand(score: number): "excellent" | "solid" | "mixed" | "tough" {
  if (score >= 75) return "excellent";
  if (score >= 55) return "solid";
  if (score >= 35) return "mixed";
  return "tough";
}

/** Deterministic fallback when AI narrative generation fails. Warm + encouraging. */
export function fallbackNarrative(score: number): string {
  switch (narrativeBand(score)) {
    case "excellent": return "You crushed it this week — you stayed on top of your budget across the board. Keep it rolling!";
    case "solid":     return "Great week — you're building real momentum, with just one area to keep an eye on.";
    case "mixed":     return "Nice progress this week — you nailed some areas, and the rest are easy wins waiting for next week.";
    case "tough":     return "Every week is a fresh start, and showing up is the biggest step — next week is yours.";
  }
}

/**
 * Monday of the current UTC week as YYYY-MM-DD. Used as the score row key
 * so weekly cron writes are idempotent.
 */
export function mondayOfWeek(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = d.getUTCDay() || 7; // make Sun = 7
  d.setUTCDate(d.getUTCDate() - (dayNum - 1));
  return d.toISOString().slice(0, 10);
}
