/**
 * Pure compound-growth math for the public compound-interest calculator
 * (/resources/compound-interest-calculator). No imports, no side effects —
 * shared by the client component and unit tests.
 *
 * Model: end-of-month contributions; the nominal annual rate compounded
 * `n` times/year is converted to an effective monthly growth factor
 * (1 + r/n)^(n/12), so daily/monthly/annual compounding all walk the same
 * monthly loop. Results are nominal, pre-tax, no fees or inflation — the
 * page copy carries the disclaimer.
 */

export type Compounding = "daily" | "monthly" | "annually";

export interface CompoundInputs {
  /** Starting balance, dollars. */
  principal: number;
  /** Added at the END of each month, dollars. */
  monthlyContribution: number;
  /** Nominal annual rate, percent (7 = 7%). */
  annualRatePct: number;
  /** Whole years, clamped to 0..MAX_YEARS. */
  years: number;
  compounding: Compounding;
}

export interface YearSnapshot {
  year: number;
  balance: number;
  contributed: number;
  /** balance − contributed: what compounding earned, cumulative. */
  growth: number;
}

export interface CompoundResult {
  /** Snapshot at the final year (year 0 passthrough when years = 0). */
  final: YearSnapshot;
  byYear: YearSnapshot[];
  /** Rule-of-72 estimate of years to double; null at 0%. */
  doublingYears: number | null;
  /**
   * First year whose growth exceeds that same year's contributions — the
   * "your money now earns more than you put in" moment. Null when there are
   * no contributions or it never happens within the horizon.
   */
  crossoverYear: number | null;
}

const PERIODS_PER_YEAR: Record<Compounding, number> = {
  daily: 365,
  monthly: 12,
  annually: 1,
};

export const MAX_YEARS = 60;

export function projectCompoundGrowth(inputs: CompoundInputs): CompoundResult {
  const principal = Math.max(0, inputs.principal || 0);
  const contribution = Math.max(0, inputs.monthlyContribution || 0);
  const ratePct = Math.max(0, inputs.annualRatePct || 0);
  const years = Math.min(MAX_YEARS, Math.max(0, Math.floor(inputs.years || 0)));

  const n = PERIODS_PER_YEAR[inputs.compounding];
  const monthlyFactor = Math.pow(1 + ratePct / 100 / n, n / 12);

  let balance = principal;
  let contributed = principal;
  const byYear: YearSnapshot[] = [];
  let crossoverYear: number | null = null;
  let prevYearBalance = principal;
  let prevYearContributed = principal;

  for (let month = 1; month <= years * 12; month++) {
    balance = balance * monthlyFactor + contribution;
    contributed += contribution;

    if (month % 12 === 0) {
      const year = month / 12;
      byYear.push({ year, balance, contributed, growth: balance - contributed });

      const yearGrowth =
        balance - prevYearBalance - (contributed - prevYearContributed);
      if (
        crossoverYear === null &&
        contribution > 0 &&
        yearGrowth > contribution * 12
      ) {
        crossoverYear = year;
      }
      prevYearBalance = balance;
      prevYearContributed = contributed;
    }
  }

  const final: YearSnapshot =
    byYear[byYear.length - 1] ??
    { year: 0, balance: principal, contributed: principal, growth: 0 };

  return {
    final,
    byYear,
    doublingYears: ratePct > 0 ? 72 / ratePct : null,
    crossoverYear,
  };
}
