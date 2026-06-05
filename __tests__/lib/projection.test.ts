import { projectHolding, HORIZONS } from "@/lib/projection";

describe("HORIZONS", () => {
  it("contains exactly 10, 20, and 30 year horizons", () => {
    expect(HORIZONS).toEqual([10, 20, 30]);
  });
});

describe("projectHolding", () => {
  const SHARES = 100;
  const PRICE_CENTS = 5000_00; // $5,000 per share → $500,000 principal
  const CAGR_BPS = 700;        // 7% CAGR
  const STDEV_BPS = 1500;      // 15% annual volatility
  const YEARS = 10;

  it("expected value equals principal × (1 + cagr)^years", () => {
    const { expected } = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, null, YEARS);
    const principal = SHARES * PRICE_CENTS; // 50,000,000 cents
    const expectedCalc = principal * Math.pow(1 + 0.07, 10);
    expect(expected).toBeCloseTo(expectedCalc, 0);
  });

  it("low band is below expected", () => {
    const { low, expected } = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, YEARS);
    expect(low).toBeLessThan(expected);
  });

  it("high band is above expected", () => {
    const { high, expected } = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, YEARS);
    expect(high).toBeGreaterThan(expected);
  });

  it("low and high are symmetric in log space: high/expected == expected/low", () => {
    const { low, expected, high } = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, YEARS);
    // The formula is expected * exp(±σ√N), so high/expected == expected/low
    expect(high / expected).toBeCloseTo(expected / low, 5);
  });

  it("null stdev collapses spread — low == high == expected", () => {
    const { low, expected, high } = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, null, YEARS);
    expect(low).toBeCloseTo(expected, 0);
    expect(high).toBeCloseTo(expected, 0);
  });

  it("zero stdev also collapses spread", () => {
    const { low, expected, high } = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, 0, YEARS);
    expect(low).toBeCloseTo(expected, 0);
    expect(high).toBeCloseTo(expected, 0);
  });

  it("longer horizon produces a larger expected value", () => {
    const result10 = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, 10);
    const result30 = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, 30);
    expect(result30.expected).toBeGreaterThan(result10.expected);
  });

  it("longer horizon widens the spread band more than a shorter one", () => {
    const r10 = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, 10);
    const r30 = projectHolding(SHARES, PRICE_CENTS, CAGR_BPS, STDEV_BPS, 30);
    const spread10 = r10.high / r10.low;
    const spread30 = r30.high / r30.low;
    expect(spread30).toBeGreaterThan(spread10);
  });

  it("zero shares produces zero expected value", () => {
    const { expected } = projectHolding(0, PRICE_CENTS, CAGR_BPS, STDEV_BPS, YEARS);
    expect(expected).toBe(0);
  });

  it("zero price per share produces zero expected value", () => {
    const { expected } = projectHolding(SHARES, 0, CAGR_BPS, STDEV_BPS, YEARS);
    expect(expected).toBe(0);
  });

  it("zero CAGR — principal stays flat (no growth, no shrink)", () => {
    const principal = SHARES * PRICE_CENTS;
    const { expected } = projectHolding(SHARES, PRICE_CENTS, 0, null, YEARS);
    expect(expected).toBeCloseTo(principal, 0);
  });

  it("negative CAGR represents a declining asset", () => {
    const { expected } = projectHolding(SHARES, PRICE_CENTS, -500, null, YEARS); // -5% CAGR
    const principal = SHARES * PRICE_CENTS;
    expect(expected).toBeLessThan(principal);
  });

  it("fractional shares are handled correctly", () => {
    const { expected } = projectHolding(0.5, PRICE_CENTS, CAGR_BPS, null, YEARS);
    const { expected: expectedFull } = projectHolding(1, PRICE_CENTS, CAGR_BPS, null, YEARS);
    expect(expected).toBeCloseTo(expectedFull / 2, 0);
  });
});
