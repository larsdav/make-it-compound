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
 * Basis (2026-07-13): the spending, savings, and category factors grade the
 * CURRENT MONTH'S PACE — month-to-date spend vs. the monthly budget prorated
 * to the days elapsed (scoreWindowFor + prorateMonthlyCents). This matches
 * how users actually watch their money ("13 days into July, am I on plan?")
 * and fixes the old single-week basis, which punished whichever week the
 * monthly bills happened to cluster in (/4 pro-rating turned a normal
 * car-payment + daycare week into an "85% overshoot") and whiplashed scores
 * 30+ points week to week. When a score Monday lands in the first
 * MIN_MTD_DAYS of a month (too few days to grade fairly), the window is the
 * PREVIOUS FULL MONTH instead — the first Monday of a month scores "how did
 * last month end up". Engagement stays weekly — it's the one factor that
 * should react fast. The cadence is unchanged: one row per user per Monday.
 *
 * Caller (the weekly cron) is responsible for fetching the inputs and
 * persisting the result. This module is pure so it can be unit-tested
 * without D1 access.
 */

import { savingsRateBasis } from "@/lib/savings-rate";

/** Minimum month-to-date days before the month is graded on its own pace;
 *  below this the previous full month is scored instead. */
export const MIN_MTD_DAYS = 7;

export interface ScoreWindow {
  /** Inclusive start — always the 1st of a month. */
  windowStart: string;
  /** Exclusive end — the score date (MTD) or the 1st of the score month. */
  windowEnd:   string;
  windowDays:  number;
  basis: "month_to_date" | "previous_month";
}

/** The scoring window for a given score Monday (YYYY-MM-DD, UTC). */
export function scoreWindowFor(scoreDate: string): ScoreWindow {
  const end        = new Date(scoreDate + "T00:00:00Z");
  const monthStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
  const elapsed    = Math.round((end.getTime() - monthStart.getTime()) / 86_400_000);
  if (elapsed >= MIN_MTD_DAYS) {
    return {
      windowStart: monthStart.toISOString().slice(0, 10),
      windowEnd:   scoreDate,
      windowDays:  elapsed,
      basis:       "month_to_date",
    };
  }
  const prevStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1));
  return {
    windowStart: prevStart.toISOString().slice(0, 10),
    windowEnd:   monthStart.toISOString().slice(0, 10),
    windowDays:  Math.round((monthStart.getTime() - prevStart.getTime()) / 86_400_000),
    basis:       "previous_month",
  };
}

/**
 * Prorate a MONTHLY figure onto the scoring window: monthly × windowDays /
 * days-in-that-month. The window never spans a month boundary by
 * construction, so the fraction is exact — a previous_month window prorates
 * to exactly the monthly figure.
 */
export function prorateMonthlyCents(monthlyCents: number, window: ScoreWindow): number {
  const s = new Date(window.windowStart + "T00:00:00Z");
  const daysInMonth = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 0)).getUTCDate();
  return Math.round((monthlyCents * window.windowDays) / daysInMonth);
}

export interface ScoreInputs {
  /** Take-home over the window in cents (monthly × monthlyToWindowCents). 0 = unknown. */
  takeHomeCents: number;
  /** Spend over the window in cents. */
  spentCents: number;
  /** Budget ceiling for the window in cents (window-normalized). */
  budgetedCents: number;
  /** Per-category breakdown for the top 3 over the window, in cents — actual vs. budgeted. */
  topCategories: Array<{ name: string; spent: number; budgeted: number }>;
  /** Did the user log in this week? (Engagement stays weekly.) */
  loggedIn: boolean;
  /** Did the user make a manual action (budget edit, goal update, etc.) */
  manualAction: boolean;
  /** Declared pre-paycheck saving over the WINDOW (window-normalized),
   *  household-summed. Optional — absent (or all-zero) keeps the legacy
   *  net-only savings sub-score unchanged. Folded into the savings factor so
   *  a user saving heavily pre-tax isn't scored as if they save nothing.
   *  See [[lib/savings/pretax]]. */
  pretax401kCents?: number;
  pretaxMatchCents?: number;
  pretaxHsaCents?: number;
  /** Declared gross over the WINDOW (window-normalized), household-summed.
   *  When present and consistent, switches the savings factor to a true
   *  "% of gross" (taxes in the denom). */
  grossIncomeCents?: number | null;
  /** Pay Yourself First view (method-aware scoring, 2026-06-12). When
   *  present, the categoryConsistency sub-score is replaced by the savings-
   *  transfer signal — PYF has no category budgets, so scoring envelope
   *  adherence would grade the user on a thing their method says not to do.
   *  Detection is best-effort (specs/budget-methods.md): 'detected' earns
   *  full marks; 'not_detected' and 'untrackable' are NEUTRAL, never a
   *  penalty — a non-detected transfer is "not yet recorded", not "not
   *  done". The caller also passes budgetedCents = window-normalized
   *  available-to-spend so spendingVsBudget grades spend against the
   *  method's own ceiling. */
  payYourselfFirst?: {
    transferStatus: "detected" | "partial" | "not_detected" | "untrackable";
    /** Running total moved toward savings + the target, so 'partial' scores
     *  proportionally instead of flat-neutral. Optional: a caller with only
     *  the status still scores at the neutral floor. */
    savedCents?:  number;
    targetCents?: number;
  };
}

export interface ScoreComponents {
  spendingVsBudget:    number;
  savingsRate:         number;
  categoryConsistency: number;
  engagement:          number;
}

/**
 * The raw facts behind a score, persisted alongside the components so the
 * dashboard can EXPLAIN the number in dollars ("you spent $X of your $Y
 * spending room; the big items were …") instead of showing four bare
 * sub-scores. Written by scoreOneUser; absent on rows written before
 * 2026-07-13 — every consumer must treat it as optional.
 */
export interface ScoreExplanation {
  v: 1;
  windowDays:  number;
  /** Window bounds: [windowStart, windowEnd) — see scoreWindowFor. */
  windowStart: string;
  windowEnd:   string;
  /** How the window was framed: this month's pace, or last full month
   *  (score Mondays in a month's first MIN_MTD_DAYS days). */
  basis: "month_to_date" | "previous_month";
  spentCents:    number;
  /** Window budget ceiling. 0 = no budget known (spending factor was neutral). */
  budgetCents:   number;
  /** Window take-home. 0 = unknown (savings factor was neutral). */
  takeHomeCents: number;
  /** Window pre-paycheck saving (401k + match + HSA). */
  pretaxCents:   number;
  /** Real savings rate over the window, 0–100 int. Null = income unknown. */
  savingsRatePct: number | null;
  /** Top spend categories over the window (real names, budgeted 0 = none set). */
  topCategories: Array<{ name: string; spentCents: number; budgetedCents: number }>;
  /** The largest individual purchases in the window — the "what was spent
   *  where" detail (merchant/description, date, category). */
  topTransactions: Array<{
    date:         string;
    label:        string;
    amountCents:  number;
    categoryName: string | null;
  }>;
  /** Framed budget method slug at scoring time (null = classic/none). */
  method: string | null;
  /** PYF only: what the categoryConsistency factor was graded on. */
  pyfTransferStatus?: "detected" | "partial" | "not_detected" | "untrackable";
  loggedIn:     boolean;
  manualAction: boolean;
}

export interface ScoreResult {
  score:      number;
  components: ScoreComponents;
  /** Real savings rate over the window, 0–100 int; null when income unknown.
   *  Surfaced so the caller can persist it into the ScoreExplanation without
   *  re-deriving the savingsRateBasis. */
  savingsRatePct: number | null;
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
 * Savings sub-score on the REAL rate (the analytics card's basis) over the
 * scoring window. All inputs arrive window-normalized (the caller converts
 * monthly figures via monthlyToWindowCents). With no pre-tax/gross provided
 * this reduces to the legacy net rate `(takeHome − spent) / takeHome`.
 * 20% real rate tops out the factor.
 */
function scoreSavings(input: ScoreInputs): { points: number; ratePct: number | null } {
  const basis = savingsRateBasis({
    takeHomeCents:    input.takeHomeCents,
    cashSavedCents:   input.takeHomeCents - input.spentCents,
    four01kCents:     input.pretax401kCents ?? 0,
    matchCents:       input.pretaxMatchCents ?? 0,
    hsaCents:         input.pretaxHsaCents ?? 0,
    grossIncomeCents: input.grossIncomeCents ?? null,
  });
  if (basis.incomeCents <= 0) return { points: 12, ratePct: null }; // unknown — neutral
  const rate = basis.savedCents / basis.incomeCents;
  const ratePct = Math.round(rate * 100);
  if (rate >= 0.20) return { points: 25, ratePct };
  if (rate <= 0)    return { points: 0,  ratePct };
  return { points: Math.round((rate / 0.20) * 25), ratePct };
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
 *  is the method's whole adherence signal. Detected = full marks; 'partial'
 *  scales between the neutral floor and full marks by how much of the target
 *  actually landed; 'not_detected'/'untrackable' stay NEUTRAL (best-effort
 *  detection must never punish — the client may save where we can't see).
 *
 *  `savedCents`/`targetCents` are optional so a caller that only has the
 *  status still scores 'partial' at the neutral floor rather than throwing. */
function scorePyfTransfer(
  status: "detected" | "partial" | "not_detected" | "untrackable",
  savedCents?: number,
  targetCents?: number,
): number {
  if (status === "detected") return 25;
  if (status === "partial" && savedCents != null && targetCents != null && targetCents > 0) {
    const pct = Math.min(1, Math.max(0, savedCents / targetCents));
    return Math.round(12 + pct * (25 - 12));
  }
  return 12;
}

export function computeHealthScore(input: ScoreInputs): ScoreResult {
  const savings = scoreSavings(input);
  const components: ScoreComponents = {
    spendingVsBudget:    scoreSpending(input.spentCents, input.budgetedCents),
    savingsRate:         savings.points,
    categoryConsistency: input.payYourselfFirst
      ? scorePyfTransfer(
          input.payYourselfFirst.transferStatus,
          input.payYourselfFirst.savedCents,
          input.payYourselfFirst.targetCents,
        )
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
  return { score, components, savingsRatePct: savings.ratePct };
}

/**
 * Split a stored `budget_health_scores.components` JSON string into the four
 * sub-scores + the optional explanation. One parser for every reader (the
 * /latest route + the server seed) so the wire shape can't drift: rows
 * written before 2026-07-13 hold exactly the four component keys; newer rows
 * carry a nested `inputs` object (ScoreExplanation). Throws on unparseable
 * JSON — callers already treat the column as trusted (it has since launch).
 */
export function parseStoredComponents(json: string): {
  components:  ScoreComponents;
  explanation: ScoreExplanation | null;
} {
  const raw = JSON.parse(json) as ScoreComponents & { inputs?: ScoreExplanation };
  const { inputs, ...components } = raw;
  return { components, explanation: inputs ?? null };
}

export function narrativeBand(score: number): "excellent" | "solid" | "mixed" | "tough" {
  if (score >= 75) return "excellent";
  if (score >= 55) return "solid";
  if (score >= 35) return "mixed";
  return "tough";
}

/** Deterministic fallback when AI narrative generation fails or its output
 *  violates the informational-only guard. Plain statements of state — no
 *  advice, no hype (the pre-2026-07-13 copy said "you crushed it", which a
 *  47-score row served verbatim). */
export function fallbackNarrative(score: number): string {
  switch (narrativeBand(score)) {
    case "excellent": return "Spending, saving, and engagement all came in on plan this period.";
    case "solid":     return "Most areas came in on plan this period, with one running behind.";
    case "mixed":     return "A mixed period — some areas came in on plan while others ran over.";
    case "tough":     return "This period ran well over plan in most areas.";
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
