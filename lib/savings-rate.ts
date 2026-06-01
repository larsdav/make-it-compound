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
