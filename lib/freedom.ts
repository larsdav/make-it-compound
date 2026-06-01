/**
 * Freedom engine — the unified "when will I be free?" calculation that powers
 * a single hero metric across the whole wealth journey: debt payoff → $0 →
 * financial independence.
 *
 * The same math serves two audiences that look opposite but aren't:
 *   - Debt-payoff crowd (Ramsey "Baby Steps"): hero = "debt-free by <date>"
 *   - FI/FIRE crowd: hero = "financially independent by <date>" (Years to FI)
 *
 * Both are just a projected freedom date for money directed at net worth.
 * The trajectory line crosses zero; the headline flips at the crossing.
 *
 * PHASE DETECTION keys off **toxic debt only**, never net worth or total debt.
 * A leveraged investor with a $400k mortgage but no consumer debt is a
 * wealth-builder, not a debt-crusher — they must land in the FI view. See
 * `classifyDebt`. Good/strategic debt (low-rate, asset-backed) is excluded
 * from the debt-free countdown; only its interest is a true expense, while
 * its principal payments build net worth like any other contribution.
 *
 * Pure functions only — all amounts integer cents, all rates basis points,
 * mirroring [[lib/interest/payoff]] and [[lib/debts]]. No I/O. Reuses
 * `amortize` for single-debt math; multi-debt payoff uses a month-by-month
 * avalanche/snowball simulation.
 *
 * Income for the FI side comes from [[lib/income]] (`resolveMonthlyIncome`),
 * which prefers a transaction-derived trailing average over the declared
 * `profiles.monthly_income_cents` — variable/multiple incomes are the norm
 * in this audience and a stale declared number makes Years-to-FI wrong.
 */

export type DebtType =
  | "credit_card"
  | "student_loan"
  | "auto"
  | "mortgage"
  | "personal"
  | "medical"
  | "other";

/**
 * `auto`      — classify by type + APR (the default).
 * `payoff`    — force toxic: include in the debt-free countdown.
 * `strategic` — force productive: carry it, exclude from the countdown.
 *
 * `treatment` is the user/coach override. It will be backed by a nullable
 * `debts.treatment` column (separate migration, all envs); until then callers
 * pass `undefined`/`"auto"` and classification falls back to type + APR.
 */
export type DebtTreatment = "auto" | "payoff" | "strategic";

export interface FreedomDebt {
  id:               string;
  type:             DebtType;
  balanceCents:     number;
  aprBps:           number;
  minPaymentCents:  number;
  treatment?:       DebtTreatment;
}

export type FreedomPhase = "debt_payoff" | "wealth_building";
export type FreedomKind  = "debt_free" | "financial_independence";

export interface FreedomInput {
  /** Defaults to now. Pinned for deterministic tests. */
  today?:                          Date;
  debts:                           FreedomDebt[];
  /** Extra beyond the sum of toxic minimum payments, thrown at the target debt. */
  extraDebtPaymentCents:           number;
  /** Resolved take-home income — see [[lib/income]]. */
  monthlyIncomeCents:              number;
  /**
   * True monthly consumption — the FI expense base. MUST exclude savings/
   * investment transfers and debt *principal*; SHOULD include debt *interest*
   * and ordinary living costs. Drives the FI number (25× annual).
   */
  monthlySpendingCents:            number;
  /**
   * Investable assets net of toxic debt — what actually funds the 4% rule.
   * Excludes primary-residence equity (a home doesn't pay a 4% dividend).
   */
  investableNetWorthCents:         number;
  /** Savings + investing per month in the wealth-building phase. */
  monthlyWealthContributionCents:  number;
  /** Default 0.04 (the 4% rule → FI number = 25× annual spend). */
  safeWithdrawalRate?:             number;
  /** Default 0.05 — conservative real (inflation-adjusted) return. */
  annualRealReturn?:               number;
  /** Debt-payoff ordering. Default "avalanche" (interest-optimal). */
  payoffStrategy?:                 "avalanche" | "snowball";
}

export interface DebtFreeResult {
  months:                       number;
  date:                         string;   // ISO yyyy-mm-dd
  totalInterestCents:           number;
  /** Interest avoided vs paying only minimums. 0 if minimums never converge. */
  interestSavedVsMinimumCents:  number;
  /** Toxic debt ids in the order they get retired. */
  payoffOrder:                  string[];
}

export interface FiResult {
  fiNumberCents:            number;
  /** null when contributions can never reach the number (≤ 0 contribution). */
  years:                    number | null;
  date:                     string | null;
  investableNetWorthCents:  number;
  monthlyContributionCents: number;
}

export interface FreedomResult {
  phase:               FreedomPhase;
  toxicDebtCents:      number;
  strategicDebtCents:  number;
  /** null when there's no toxic debt. */
  debtFree:            DebtFreeResult | null;
  /** null when income/spend make the FI number uncomputable. */
  financialIndependence: FiResult | null;
  /** The default hero, chosen by phase. Both sub-objects stay populated so a
   *  manual toggle can always show the other view. */
  freedomKind:         FreedomKind;
  freedomDate:         string | null;
}

/** APR at/above which gray-type debt is treated as toxic (crush it). 6%. */
export const TOXIC_APR_THRESHOLD_BPS = 600;
/** Toxic balance above which we default to the debt-payoff hero. */
export const PHASE_FLOOR_CENTS = 100;
export const DEFAULT_SAFE_WITHDRAWAL_RATE = 0.04;
export const DEFAULT_ANNUAL_REAL_RETURN = 0.05;
/** Hard cap so a non-converging simulation can't loop forever (100 years). */
const MAX_MONTHS = 1200;

/**
 * Is this debt "toxic" (belongs in the debt-free countdown) or "strategic"
 * (productive/cheap — carry it)? Override wins; otherwise type + APR.
 */
export function classifyDebt(debt: FreedomDebt): "payoff" | "strategic" {
  if (debt.treatment === "payoff") return "payoff";
  if (debt.treatment === "strategic") return "strategic";

  switch (debt.type) {
    case "credit_card":
    case "personal":
    case "medical":
      return "payoff";
    case "mortgage":
      return "strategic";
    case "auto":
    case "student_loan":
    case "other":
      return debt.aprBps >= TOXIC_APR_THRESHOLD_BPS ? "payoff" : "strategic";
  }
}

function addMonths(d: Date, months: number): string {
  const r = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, d.getUTCDate()));
  return r.toISOString().slice(0, 10);
}

/**
 * Month-by-month simulation of paying off a set of debts with a fixed total
 * monthly budget, rolling freed-up minimums into the target debt (debt
 * avalanche by APR desc, or snowball by balance asc).
 *
 * Returns null if the budget can't cover total interest (balances grow) or
 * the run exceeds MAX_MONTHS. All amounts integer cents.
 */
function simulatePayoff(
  debts:             FreedomDebt[],
  totalBudgetCents:  number,
  strategy:          "avalanche" | "snowball",
): { months: number; totalInterestCents: number; payoffOrder: string[] } | null {
  const balances = debts.map((d) => ({ id: d.id, balance: d.balanceCents, aprBps: d.aprBps, min: d.minPaymentCents }));
  const sumMin = balances.reduce((s, b) => s + b.min, 0);
  if (totalBudgetCents < sumMin) return null;

  let months = 0;
  let totalInterest = 0;
  const payoffOrder: string[] = [];

  while (balances.some((b) => b.balance > 0)) {
    if (++months > MAX_MONTHS) return null;

    // Accrue one month of interest.
    for (const b of balances) {
      if (b.balance <= 0) continue;
      const interest = Math.round(b.balance * (b.aprBps / 10000) / 12);
      b.balance += interest;
      totalInterest += interest;
    }

    let budget = totalBudgetCents;

    // Minimums first (only on debts that still owe).
    for (const b of balances) {
      if (b.balance <= 0) continue;
      const pay = Math.min(b.min, b.balance, budget);
      b.balance -= pay;
      budget -= pay;
    }

    // Roll the remainder onto the strategy target.
    const active = () => balances.filter((b) => b.balance > 0);
    while (budget > 0 && active().length > 0) {
      const target = active().sort((a, b) =>
        strategy === "avalanche" ? b.aprBps - a.aprBps : a.balance - b.balance,
      )[0]!;
      const pay = Math.min(budget, target.balance);
      target.balance -= pay;
      budget -= pay;
    }

    // Record any debts retired this month.
    for (const b of balances) {
      if (b.balance <= 0 && !payoffOrder.includes(b.id)) payoffOrder.push(b.id);
    }
  }

  return { months, totalInterestCents: totalInterest, payoffOrder };
}

/**
 * Years for `currentCents` plus `monthlyContributionCents` to compound up to
 * `targetCents` at `annualRealReturn`. Closed-form future-value-of-annuity
 * solved for n. Returns null when the target can never be reached
 * (contribution ≤ 0 and current < target).
 */
export function yearsToTarget(
  currentCents:             number,
  monthlyContributionCents: number,
  targetCents:              number,
  annualRealReturn:         number,
): number | null {
  if (currentCents >= targetCents) return 0;
  if (monthlyContributionCents <= 0) return null;

  const r = annualRealReturn / 12;
  if (r === 0) {
    const months = (targetCents - currentCents) / monthlyContributionCents;
    return months / 12;
  }
  // FV = P(1+r)^n + PMT·((1+r)^n − 1)/r  →  solve for n.
  const P = currentCents;
  const PMT = monthlyContributionCents;
  const numerator = targetCents * r + PMT;
  const denominator = P * r + PMT;
  if (denominator <= 0) return null;
  const n = Math.log(numerator / denominator) / Math.log(1 + r);
  if (!Number.isFinite(n) || n < 0) return null;
  return n / 12;
}

export function computeFreedom(input: FreedomInput): FreedomResult {
  const today = input.today ?? new Date();
  const swr = input.safeWithdrawalRate ?? DEFAULT_SAFE_WITHDRAWAL_RATE;
  const realReturn = input.annualRealReturn ?? DEFAULT_ANNUAL_REAL_RETURN;

  const toxic = input.debts.filter((d) => classifyDebt(d) === "payoff" && d.balanceCents > 0);
  const strategic = input.debts.filter((d) => classifyDebt(d) === "strategic" && d.balanceCents > 0);
  const toxicDebtCents = toxic.reduce((s, d) => s + d.balanceCents, 0);
  const strategicDebtCents = strategic.reduce((s, d) => s + d.balanceCents, 0);

  // ── Debt-free projection (toxic only) ───────────────────────────────────
  let debtFree: DebtFreeResult | null = null;
  if (toxicDebtCents > 0) {
    // Default to avalanche (mathematically optimal); snowball is a per-user
    // preference the caller can thread through later via FreedomInput.
    const strategy: "avalanche" | "snowball" = input.payoffStrategy ?? "avalanche";
    const sumMin = toxic.reduce((s, d) => s + d.minPaymentCents, 0);
    const budget = sumMin + Math.max(0, input.extraDebtPaymentCents);

    const accel = simulatePayoff(toxic, budget, strategy);
    if (accel) {
      const baseline = simulatePayoff(toxic, sumMin, strategy);
      const saved = baseline ? Math.max(0, baseline.totalInterestCents - accel.totalInterestCents) : 0;
      debtFree = {
        months:                      accel.months,
        date:                        addMonths(today, accel.months),
        totalInterestCents:          accel.totalInterestCents,
        interestSavedVsMinimumCents: saved,
        payoffOrder:                 accel.payoffOrder,
      };
    }
  }

  // ── FI projection ────────────────────────────────────────────────────────
  let financialIndependence: FiResult | null = null;
  if (input.monthlySpendingCents > 0 && swr > 0) {
    const fiNumberCents = Math.round((input.monthlySpendingCents * 12) / swr);
    const years = yearsToTarget(
      input.investableNetWorthCents,
      input.monthlyWealthContributionCents,
      fiNumberCents,
      realReturn,
    );
    financialIndependence = {
      fiNumberCents,
      years,
      date:                     years === null ? null : addMonths(today, Math.ceil(years * 12)),
      investableNetWorthCents:  input.investableNetWorthCents,
      monthlyContributionCents: input.monthlyWealthContributionCents,
    };
  }

  // ── Phase + hero ──────────────────────────────────────────────────────────
  const phase: FreedomPhase = toxicDebtCents > PHASE_FLOOR_CENTS ? "debt_payoff" : "wealth_building";
  const freedomKind: FreedomKind = phase === "debt_payoff" ? "debt_free" : "financial_independence";
  const freedomDate =
    freedomKind === "debt_free" ? debtFree?.date ?? null : financialIndependence?.date ?? null;

  return {
    phase,
    toxicDebtCents,
    strategicDebtCents,
    debtFree,
    financialIndependence,
    freedomKind,
    freedomDate,
  };
}
