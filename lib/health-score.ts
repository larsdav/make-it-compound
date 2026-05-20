/**
 * Budget Health Score — pure compute layer.
 *
 * Score is 0–100, broken into four sub-scores (each 0–25):
 *   1. spendingVsBudget    — actual vs. budgeted (closer = better)
 *   2. savingsRate         — % of take-home saved/unspent
 *   3. categoryConsistency — under-budget in top 3 categories
 *   4. engagement          — logins + manual actions this week
 *
 * Caller (the weekly cron) is responsible for fetching the inputs and
 * persisting the result. This module is pure so it can be unit-tested
 * without D1 access.
 */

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
  if (overshoot <= 0.05) return 25;
  if (overshoot >= 0.30) return 0;
  // Linear scale 5%→25, 30%→0
  return Math.round(25 - ((overshoot - 0.05) / 0.25) * 25);
}

function scoreSavings(takeHome: number, spent: number): number {
  if (takeHome <= 0) return 12;
  const rate = (takeHome - spent) / takeHome;
  if (rate >= 0.20) return 25;
  if (rate <= 0)    return 0;
  return Math.round((rate / 0.20) * 25);
}

function scoreCategory(
  cats: ScoreInputs["topCategories"],
): number {
  if (cats.length === 0) return 12;
  let pts = 0;
  for (const c of cats.slice(0, 3)) {
    if (c.budgeted <= 0) continue;
    if (c.spent <= c.budgeted) pts += 8;
  }
  // Top-out at 25 (3 cats × 8 = 24, so a tiny bonus for hitting all three).
  return cats.length >= 3 && pts === 24 ? 25 : pts;
}

function scoreEngagement(loggedIn: boolean, manual: boolean): number {
  if (manual) return 25;
  if (loggedIn) return 15;
  return 0;
}

export function computeHealthScore(input: ScoreInputs): ScoreResult {
  const components: ScoreComponents = {
    spendingVsBudget:    scoreSpending(input.spentCents, input.budgetedCents),
    savingsRate:         scoreSavings(input.monthlyTakeHomeCents / 4, input.spentCents),
    categoryConsistency: scoreCategory(input.topCategories),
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
  if (score >= 80) return "excellent";
  if (score >= 60) return "solid";
  if (score >= 40) return "mixed";
  return "tough";
}

/** Deterministic fallback when AI narrative generation fails. */
export function fallbackNarrative(score: number): string {
  switch (narrativeBand(score)) {
    case "excellent": return "You crushed it this week — you stayed under budget in every major category.";
    case "solid":     return "Solid week overall, though there's a category or two to keep an eye on.";
    case "mixed":     return "A mixed week — you nailed some areas but went over in others.";
    case "tough":     return "Tough week, but that's what we're here for. Let's look at what happened.";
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
