/**
 * Amortization helper — unit tests.
 *
 * Validates the math used by the interest page's payoff slider.
 */

import { amortize } from "@/lib/interest/payoff";

describe("amortize()", () => {
  describe("guard rails", () => {
    it("returns null when balance is zero", () => {
      expect(amortize(0, 1800, 10000)).toBeNull();
    });
    it("returns null when balance is negative", () => {
      expect(amortize(-5000, 1800, 10000)).toBeNull();
    });
    it("returns null when payment is zero", () => {
      expect(amortize(500000, 1800, 0)).toBeNull();
    });
    it("returns null when payment is negative", () => {
      expect(amortize(500000, 1800, -100)).toBeNull();
    });
    it("returns null when APR is negative", () => {
      expect(amortize(500000, -100, 10000)).toBeNull();
    });
    it("returns null when any input is NaN", () => {
      expect(amortize(NaN, 1800, 10000)).toBeNull();
      expect(amortize(500000, NaN, 10000)).toBeNull();
      expect(amortize(500000, 1800, NaN)).toBeNull();
    });
    it("returns null when any input is Infinity", () => {
      expect(amortize(Infinity, 1800, 10000)).toBeNull();
    });
    it("returns null when payment cannot cover monthly interest accrual", () => {
      // $5,000 balance at 24% APR accrues $100/mo in interest.
      // $50/mo payment would never pay it off.
      expect(amortize(500_000, 2400, 5000)).toBeNull();
    });
    it("returns null when payment exactly equals monthly interest", () => {
      // $1000 balance × 12% APR / 12 = $10/mo interest.
      expect(amortize(100_000, 1200, 1000)).toBeNull();
    });
  });

  describe("zero APR", () => {
    it("simple division when no interest accrues", () => {
      const r = amortize(120_000, 0, 10_000); // $1200 / $100 = 12 months
      expect(r).not.toBeNull();
      expect(r!.months).toBe(12);
      expect(r!.interestCents).toBe(0);
    });
    it("rounds up partial months at 0% APR", () => {
      const r = amortize(100_000, 0, 30_000); // $1000 / $300 = 3.33 → 4
      expect(r!.months).toBe(4);
    });
  });

  describe("happy path math", () => {
    it("matches known textbook value at 6% / 30yr mortgage", () => {
      // $200,000 at 6% APR with $1,199.10/mo payment ≈ 360 months.
      const r = amortize(200_000_00, 600, 1_199_10);
      expect(r).not.toBeNull();
      expect(r!.months).toBeGreaterThanOrEqual(359);
      expect(r!.months).toBeLessThanOrEqual(361);
      // Total interest ≈ $231,676. Allow small rounding window.
      expect(r!.interestCents).toBeGreaterThan(230_000_00);
      expect(r!.interestCents).toBeLessThan(233_000_00);
    });

    it("CC at 22% APR, $5k balance, $200/mo → ~34 months", () => {
      const r = amortize(500_000, 2200, 20_000);
      expect(r).not.toBeNull();
      expect(r!.months).toBeGreaterThanOrEqual(33);
      expect(r!.months).toBeLessThanOrEqual(35);
      // Total interest in the $1,700–$2,100 range.
      expect(r!.interestCents).toBeGreaterThan(150_000);
      expect(r!.interestCents).toBeLessThan(220_000);
    });

    it("higher payment → fewer months and less interest", () => {
      const baseline = amortize(500_000, 2200, 10_000);
      const extra    = amortize(500_000, 2200, 30_000);
      expect(baseline).not.toBeNull();
      expect(extra).not.toBeNull();
      expect(extra!.months).toBeLessThan(baseline!.months);
      expect(extra!.interestCents).toBeLessThan(baseline!.interestCents);
    });
  });

  describe("integer + rounding", () => {
    it("always returns integer months and integer cents", () => {
      const r = amortize(500_000, 1500, 7_500);
      expect(r).not.toBeNull();
      expect(Number.isInteger(r!.months)).toBe(true);
      expect(Number.isInteger(r!.interestCents)).toBe(true);
    });
    it("interest is never negative", () => {
      const r = amortize(100_000, 0, 50_000); // pays off in 2 months
      expect(r!.interestCents).toBeGreaterThanOrEqual(0);
    });
  });
});
