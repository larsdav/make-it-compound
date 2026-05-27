/**
 * Long-horizon investment projection math, shared between the in-app
 * /app/retirement page and the public /tools/retirement-calculator
 * marketing page.
 *
 * Volatility band is log-normal: variance scales by N years, so stdev
 * scales by √N. The naive (1 + cagr ± stdev)^N formulation collapses
 * the low band toward zero and runs the high band hot at long horizons;
 * `expected × exp(±σ√N)` is the correct shape.
 */

export const HORIZONS = [10, 20, 30] as const;

export function projectHolding(
  shares: number,
  priceCents: number,
  cagrBps: number,
  stdevBps: number | null,
  years: number,
): { low: number; expected: number; high: number } {
  const principal = shares * priceCents;
  const cagr = cagrBps / 10_000;
  const sigma = (stdevBps ?? 0) / 10_000;
  const expected = principal * Math.pow(1 + cagr, years);
  const spread = Math.exp(sigma * Math.sqrt(years));
  return {
    expected,
    low: expected / spread,
    high: expected * spread,
  };
}
