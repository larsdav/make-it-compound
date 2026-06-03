/**
 * Blended savings rate across a window of months.
 *
 * The single source of truth for "your savings rate" wherever it's shown to a
 * user about themselves (the analytics card headline + the dashboard financial-
 * health-score factor). Centralised here so the two surfaces can never drift.
 *
 * The rate is computed as a TRUE multi-month blend:
 *
 *   rate = (Σ income − Σ expense) ÷ Σ income
 *
 * NOT the mean of the per-month percentages. Averaging rates is wrong when
 * monthly income varies — a $2k-income month at -50% and a $10k-income month
 * at +30% don't average to -10%; the dollar-weighted truth is what matters.
 * Blending also smooths lumpy one-off expenses (a home repair, an annual
 * insurance premium) that crater a single month, while still telling the
 * truth: a window that genuinely outspends income stays negative (it is NOT
 * floored at 0 — see `getFreedomSnapshot` for the separate, clamped FI metric).
 *
 * CALLER CONTRACT (same as [[lib/safe-to-spend]]): the income/expense figures
 * MUST already exclude `kind='transfer'` categories (savings moves, credit-card
 * payments). This helper sums whatever it's given. Aggregate at the query site
 * with `transferExclusionClause` so saving money doesn't read as spending.
 *
 * Months with no activity (0 income AND 0 expense) contribute nothing to either
 * sum, so a partial current month or a gap naturally weights itself out.
 *
 * Returns `null` when there is no income in the window (rate is undefined —
 * render "—", not "0%").
 */

export interface SavingsRateMonth {
  income:  number;
  expense: number;
}

export interface BlendedSavingsRate {
  /** Rounded whole-percent rate, or null when the window has no income. */
  rate:   number | null;
  /** Count of months with any activity — for an "N-mo avg" label. */
  months: number;
}

export function blendedSavingsRate(rows: ReadonlyArray<SavingsRateMonth>): BlendedSavingsRate {
  let income = 0;
  let expense = 0;
  let months = 0;
  for (const r of rows) {
    income += r.income;
    expense += r.expense;
    if (r.income > 0 || r.expense > 0) months += 1;
  }
  const rate = income > 0 ? Math.round(((income - expense) / income) * 100) : null;
  return { rate, months };
}

/**
 * Drop the in-progress current calendar month from a trailing window before it's
 * blended into a savings rate. Early in any month income is $0 (the paycheck
 * hasn't landed) while expenses have accrued, so counting the partial month at
 * full weight tanks the per-month average for everyone until mid-month.
 *
 * `rows` are month-labeled (YYYY-MM); `currentMonthKey` is the in-progress month.
 * Returns the completed-month subset — UNLESS that subset has no activity at all
 * (a brand-new user whose only data is the current month), in which case the
 * current month is kept so the card still shows something rather than "—".
 */
export function selectRateMonths<T extends { month: string; income: number; expense: number }>(
  rows: ReadonlyArray<T>,
  currentMonthKey: string,
): { rows: T[]; excludedCurrent: boolean } {
  const completed = rows.filter((r) => r.month !== currentMonthKey);
  const hasCompletedActivity = completed.some((r) => r.income > 0 || r.expense > 0);
  return hasCompletedActivity
    ? { rows: completed, excludedCurrent: true }
    : { rows: rows.slice(), excludedCurrent: false };
}

/* ── Gross (true) savings rate ─────────────────────────────────────────────
 *
 * The number that reframes a middle-income family from "barely keeping up" to
 * "building real wealth": their savings rate INCLUDING the pre-paycheck money
 * (401k/match/HSA) a net-only budget app can't see.
 *
 * Two denominators, by what the user has told us:
 *
 *   1. FIRE basis (default — no declared gross). Excludes taxes from BOTH sides
 *      so no tax engine is needed:
 *
 *          net surplus  = Σ(net income) − Σ(net expense)   // post-tax saving,
 *                                                          // measured from the bank
 *          pretax saved = 401k + match + hsa               // declared / detected
 *          rate = (net surplus + pretax saved) ÷ (Σ net income + pretax saved)
 *
 *      Equivalent to adding the pre-tax bucket to BOTH numerator and denominator
 *      of the net blend.
 *
 *   2. True-gross basis (when the user declares their gross pay — migration 0066
 *      `gross_income_cents`). Income tax stops being hand-waved away and enters
 *      the denominator, so the rate is an honest "% of total compensation":
 *
 *          taxes = gross − take-home − 401k − hsa     // residual; match is NOT
 *                                                     // part of paystub gross
 *          rate  = (net surplus + pretax saved)
 *                  ─────────────────────────────────
 *                  (gross + employer match)           // = take-home + taxes
 *                                                     //   + 401k + hsa + match
 *
 *      We only trust the declared gross when it's at least the pre-tax-inclusive
 *      take-home (so the residual tax is ≥ 0); a gross entered below measured
 *      take-home is inconsistent and falls back to the FIRE basis. This basis
 *      yields a LOWER, more honest rate than FIRE — taxes are real money that
 *      doesn't build wealth.
 *
 * `netRatePct` is kept alongside so the UI can animate the reveal between the
 * naive cash-flow number and the true one. See lib/savings/pretax.
 */

export interface PretaxBuckets {
  /** Employee 401(k)/403(b) deferral, monthly cents. */
  four01kCents: number;
  /** Employer match / contribution, monthly cents. */
  matchCents: number;
  /** HSA via payroll, monthly cents. */
  hsaCents: number;
}

export interface GrossSavingsBreakdown {
  /** True savings rate including pre-tax, rounded whole percent. null = no income. */
  grossRatePct: number | null;
  /** Naive net-only rate (what a cash-flow-only app shows). null = no income. */
  netRatePct: number | null;
  /** Months of activity in the window — for an "N-mo avg" label. */
  months: number;
  /** Stacked-bar components, monthly-average cents. */
  components: {
    /** Residual post-tax cash surplus NOT already moved to a savings/investing
     *  account (= surplus − earmarked transfers). Floored at 0. */
    cashSavedCents: number;
    /** Deliberate money moved to flow_role='saving' transfers (savings + emergency
     *  fund), monthly-average net cents. Credited explicitly (earmarked model). */
    savingsTransferCents: number;
    /** Deliberate money moved to flow_role='investing' transfers (brokerage / IRA
     *  contributions visible in the bank), monthly-average net cents. */
    investTransferCents: number;
    four01kCents: number;
    matchCents: number;
    hsaCents: number;
  };
  /** Monthly take-home (net bank deposits) — the base of the income stack. */
  takeHomeCents: number;
  /** Income tax withheld, monthly-average cents. Derived as the residual
   *  gross − take-home − 401k − HSA. > 0 only when a usable declared gross drove
   *  the denominator (true-gross basis); 0 on the FIRE basis. */
  taxesCents: number;
  /** Total saved per month (sum of savings components), cents. */
  totalSavedCents: number;
  /** Denominator actually used, monthly-average cents. True-gross basis: declared
   *  gross + employer match (total compensation). FIRE basis: take-home + pretax. */
  totalIncomeCents: number;
  /** True when any pre-tax bucket is non-zero (drives the "reveal" treatment). */
  hasPretax: boolean;
  /** True when a consistent declared gross drove the denominator, so the rate is
   *  a true "% of gross" with income tax included (not the FIRE basis). */
  usingDeclaredGross: boolean;
}

/**
 * Pure basis selector shared by BOTH the analytics card (grossSavingsBreakdown)
 * and the dashboard health-score savings factor, so the two surfaces can never
 * drift on WHICH denominator they use or HOW taxes/pre-tax fold in (the contract
 * the header on this file promises). All cents are on the SAME period basis —
 * monthly for the card, weekly for the health score; the caller pre-averages.
 *
 *   • FIRE basis (no usable gross): income = take-home + pre-tax; taxes excluded.
 *   • True-gross basis (gross ≥ pre-tax-inclusive take-home): income = gross +
 *     employer match; taxes are the residual.
 *
 * `cashSavedCents` is the post-tax surplus; it's floored at 0 here so an
 * overspent period still counts pre-tax saving (mirrors the card's behaviour).
 */
export interface SavingsRateBasisInput {
  takeHomeCents:     number;
  cashSavedCents:    number;
  four01kCents:      number;
  matchCents:        number;
  hsaCents:          number;
  grossIncomeCents?: number | null;
  /** Deliberate post-tax money moved to savings/investing accounts (flow_role
   *  'saving'/'investing' transfers), same period basis. Added to the numerator
   *  ONLY — it's funded from income that's already in the denominator. The caller
   *  MUST have removed this amount from `cashSavedCents` first (cashSaved = surplus
   *  − earmarked) so the two don't double-count. Defaults to 0 → legacy behaviour. */
  earmarkedSavedCents?: number;
}

export interface SavingsRateBasis {
  /** Denominator, cents (unrounded). */
  incomeCents:        number;
  /** Numerator — total saved, cents (unrounded). */
  savedCents:         number;
  /** Residual income tax, cents. 0 unless a usable gross drove the denominator. */
  taxesCents:         number;
  /** True when a consistent declared gross put income tax into the denominator. */
  usingDeclaredGross: boolean;
}

export function savingsRateBasis(input: SavingsRateBasisInput): SavingsRateBasis {
  const four01k  = Math.max(0, input.four01kCents);
  const match    = Math.max(0, input.matchCents);
  const hsa      = Math.max(0, input.hsaCents);
  const pretax   = four01k + match + hsa;
  const takeHome = Math.max(0, input.takeHomeCents);
  const cashSaved = Math.max(0, input.cashSavedCents);

  // See the header note on the true-gross basis: trust the declared gross only
  // when it's at least the pre-tax-inclusive take-home (residual tax ≥ 0); match
  // is NOT part of paystub gross, so it's excluded from this floor.
  const grossDeclared = Math.max(0, input.grossIncomeCents ?? 0);
  const preTaxInclusiveTakeHome = takeHome + four01k + hsa;
  const usingDeclaredGross = grossDeclared > 0 && grossDeclared >= preTaxInclusiveTakeHome;
  const taxesCents = usingDeclaredGross ? grossDeclared - preTaxInclusiveTakeHome : 0;

  const earmarked = Math.max(0, input.earmarkedSavedCents ?? 0);
  const incomeCents = usingDeclaredGross ? grossDeclared + match : takeHome + pretax;
  const savedCents  = cashSaved + earmarked + pretax;

  return { incomeCents, savedCents, taxesCents, usingDeclaredGross };
}

/**
 * Blend net cash-flow months with declared/detected pre-tax buckets into the
 * true gross savings rate plus the components the reveal card stacks.
 *
 * `pretax` figures are MONTHLY; the net rows are summed and divided by the
 * active-month count so every component lands on the same monthly-average basis
 * (otherwise a 6-month net sum can't sit next to a monthly 401k figure).
 *
 * `grossIncomeMonthlyCents` (optional, monthly, household-summed) switches the
 * denominator from the FIRE basis to a true "% of gross" — see the header note.
 * Pass null/0/undefined to keep the FIRE basis.
 *
 * `declaredTakeHomeMonthlyCents` (optional, monthly, household-summed) is the
 * user's hand-entered take-home (`profiles.monthly_income_cents`). When present
 * it sets the take-home BASIS as `max(measured deposits, declared)` — declared
 * acts as a floor, mirroring [[lib/income]].pickMonthlyIncome. This keeps the
 * card's displayed take-home + the residual tax (gross − take-home − pre-tax)
 * consistent with what the user typed in settings AND with the dashboard health
 * score, which already keys off the declared figure. Without it the basis is the
 * measured deposit average alone (prior behaviour) — a declared gross differenced
 * against measured deposits otherwise dumps untracked-income noise into "taxes".
 *
 * `earmarked` (optional, MONTHLY, household-summed net cents) credits money the
 * user deliberately moved to savings/investing accounts (flow_role='saving' /
 * 'investing' transfers) as savings on its own — so it shows even in a month
 * whose net cash flow is flat or negative. To avoid double-counting (transfers
 * are already excluded from spending, so they sit inside the surplus), the cash
 * surplus is reduced by the earmarked total before crediting: cash saved =
 * max(0, surplus − earmarked). When surplus exceeds earmarked the result is
 * unchanged from the pure net model; when it doesn't, the deliberate transfers
 * are still fully credited (funded partly by drawdown). Pass undefined to keep
 * the pure net-surplus model.
 */
export function grossSavingsBreakdown(
  rows: ReadonlyArray<SavingsRateMonth>,
  pretax: PretaxBuckets,
  grossIncomeMonthlyCents?: number | null,
  declaredTakeHomeMonthlyCents?: number | null,
  earmarked?: { savingCents: number; investingCents: number } | null,
): GrossSavingsBreakdown {
  let income = 0;
  let expense = 0;
  let months = 0;
  for (const r of rows) {
    income += r.income;
    expense += r.expense;
    if (r.income > 0 || r.expense > 0) months += 1;
  }

  const four01k = Math.max(0, pretax.four01kCents);
  const match   = Math.max(0, pretax.matchCents);
  const hsa     = Math.max(0, pretax.hsaCents);
  const pretaxMonthly = four01k + match + hsa;
  const hasPretax = pretaxMonthly > 0;

  const netRatePct = income > 0 ? Math.round(((income - expense) / income) * 100) : null;

  // Earmarked wealth-building transfers, credited explicitly (already monthly).
  const savingTransfer = Math.max(0, earmarked?.savingCents ?? 0);
  const investTransfer = Math.max(0, earmarked?.investingCents ?? 0);
  const earmarkedMonthly = savingTransfer + investTransfer;

  // Put net flow on a monthly-average basis to sit beside the monthly pretax.
  const div = months > 0 ? months : 1;
  const netIncomeMonthly = income / div;
  // The surplus already INCLUDES the earmarked transfers (they're excluded from
  // spending), so subtract them here — they're credited as their own components
  // below. What's left is the cash that wasn't deliberately moved anywhere.
  const cashSavedMonthly = Math.max(0, (income - expense) / div - earmarkedMonthly);

  // Take-home basis: prefer the higher of measured deposits and the declared
  // figure (declared as a floor — same convention as lib/income.pickMonthlyIncome).
  // This is what the displayed "Take-home pay" line and the residual-tax decomposition
  // key off, so they reconcile with settings + the health score.
  const declaredTakeHome = Math.max(0, declaredTakeHomeMonthlyCents ?? 0);
  const takeHomeMonthly = Math.max(netIncomeMonthly, declaredTakeHome);

  // Delegate the FIRE-vs-true-gross basis selection + tax residual to the shared
  // core so the dashboard health-score factor can't diverge from this card.
  const basis = savingsRateBasis({
    takeHomeCents:    takeHomeMonthly,
    cashSavedCents:   cashSavedMonthly,
    four01kCents:     four01k,
    matchCents:       match,
    hsaCents:         hsa,
    grossIncomeCents: grossIncomeMonthlyCents,
    earmarkedSavedCents: earmarkedMonthly,
  });

  const totalIncomeCents = Math.round(basis.incomeCents);
  const totalSavedCents = Math.round(basis.savedCents);
  const grossRatePct = totalIncomeCents > 0 ? Math.round((totalSavedCents / totalIncomeCents) * 100) : null;

  return {
    grossRatePct,
    netRatePct,
    months,
    components: {
      cashSavedCents: Math.round(cashSavedMonthly),
      savingsTransferCents: Math.round(savingTransfer),
      investTransferCents: Math.round(investTransfer),
      four01kCents: four01k,
      matchCents: match,
      hsaCents: hsa,
    },
    takeHomeCents: Math.round(takeHomeMonthly),
    taxesCents: Math.round(basis.taxesCents),
    totalSavedCents,
    totalIncomeCents,
    hasPretax,
    usingDeclaredGross: basis.usingDeclaredGross,
  };
}
