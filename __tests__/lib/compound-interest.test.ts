/**
 * lib/calculators/compound-interest.ts — pure math behind the public
 * compound-interest calculator. Checked against closed-form formulas:
 * lump-sum FV = P(1 + r/n)^(nt), end-of-period annuity FV = c((1+i)^m − 1)/i.
 */
import { projectCompoundGrowth, MAX_YEARS } from "@/lib/calculators/compound-interest";

const base = {
  principal: 0,
  monthlyContribution: 0,
  annualRatePct: 0,
  years: 0,
  compounding: "monthly" as const,
};

describe("projectCompoundGrowth", () => {
  it("matches the lump-sum formula with annual compounding", () => {
    const r = projectCompoundGrowth({ ...base, principal: 1000, annualRatePct: 10, years: 2, compounding: "annually" });
    expect(r.final.balance).toBeCloseTo(1000 * 1.1 ** 2, 6); // 1210
    expect(r.final.contributed).toBe(1000);
    expect(r.final.growth).toBeCloseTo(210, 6);
  });

  it("matches the lump-sum formula with monthly compounding", () => {
    const r = projectCompoundGrowth({ ...base, principal: 1000, annualRatePct: 12, years: 1 });
    expect(r.final.balance).toBeCloseTo(1000 * 1.01 ** 12, 6); // ≈1126.83
  });

  it("matches the end-of-month annuity formula for contributions", () => {
    const r = projectCompoundGrowth({ ...base, monthlyContribution: 100, annualRatePct: 12, years: 1 });
    const expected = 100 * ((1.01 ** 12 - 1) / 0.01); // ≈1268.25
    expect(r.final.balance).toBeCloseTo(expected, 6);
    expect(r.final.contributed).toBe(1200);
  });

  it("is contributions-only at 0% (no growth, no doubling estimate)", () => {
    const r = projectCompoundGrowth({ ...base, monthlyContribution: 100, years: 1 });
    expect(r.final.balance).toBeCloseTo(1200, 9);
    expect(r.final.growth).toBeCloseTo(0, 9);
    expect(r.doublingYears).toBeNull();
    expect(r.crossoverYear).toBeNull();
  });

  it("estimates doubling via the rule of 72", () => {
    const r = projectCompoundGrowth({ ...base, principal: 1, annualRatePct: 8, years: 1 });
    expect(r.doublingYears).toBeCloseTo(9, 9);
  });

  it("finds the crossover year where yearly growth beats yearly contributions", () => {
    const r = projectCompoundGrowth({ ...base, monthlyContribution: 500, annualRatePct: 7, years: 40 });
    expect(r.crossoverYear).not.toBeNull();
    const cross = r.byYear[r.crossoverYear! - 1]!;
    const prev = r.byYear[r.crossoverYear! - 2]!;
    const yearGrowth = cross.balance - prev.balance - (cross.contributed - prev.contributed);
    expect(yearGrowth).toBeGreaterThan(500 * 12);
    // And the year before it did NOT beat contributions (first crossing).
    const prev2 = r.byYear[r.crossoverYear! - 3]!;
    const prevYearGrowth = prev.balance - prev2.balance - (prev.contributed - prev2.contributed);
    expect(prevYearGrowth).toBeLessThanOrEqual(500 * 12);
  });

  it("emits one snapshot per year with monotonic balances", () => {
    const r = projectCompoundGrowth({ ...base, principal: 5000, monthlyContribution: 100, annualRatePct: 6, years: 10 });
    expect(r.byYear).toHaveLength(10);
    expect(r.byYear.map((p) => p.year)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (let i = 1; i < r.byYear.length; i++) {
      expect(r.byYear[i]!.balance).toBeGreaterThan(r.byYear[i - 1]!.balance);
    }
  });

  it("clamps hostile inputs (negatives to zero, horizon to MAX_YEARS)", () => {
    const r = projectCompoundGrowth({ principal: -50, monthlyContribution: -10, annualRatePct: -7, years: 500, compounding: "monthly" });
    expect(r.byYear).toHaveLength(MAX_YEARS);
    expect(r.final.balance).toBe(0);
    expect(r.doublingYears).toBeNull();
  });

  it("passes through year 0 (no time = starting balance)", () => {
    const r = projectCompoundGrowth({ ...base, principal: 750, annualRatePct: 7 });
    expect(r.final).toEqual({ year: 0, balance: 750, contributed: 750, growth: 0 });
    expect(r.byYear).toHaveLength(0);
  });

  it("daily compounding beats monthly which beats annual (same nominal rate)", () => {
    const inputs = { ...base, principal: 10_000, annualRatePct: 6, years: 10 };
    const daily = projectCompoundGrowth({ ...inputs, compounding: "daily" as const });
    const monthly = projectCompoundGrowth({ ...inputs, compounding: "monthly" as const });
    const annually = projectCompoundGrowth({ ...inputs, compounding: "annually" as const });
    expect(daily.final.balance).toBeGreaterThan(monthly.final.balance);
    expect(monthly.final.balance).toBeGreaterThan(annually.final.balance);
  });
});
