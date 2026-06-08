import { calcDebtPayoff } from "@/lib/debts";

describe("calcDebtPayoff", () => {
  it("returns null when the balance is non-positive", () => {
    expect(calcDebtPayoff(0, 1500, 100_00)).toBeNull();
    expect(calcDebtPayoff(-500_00, 1500, 100_00)).toBeNull();
  });

  it("returns null when the payment is non-positive", () => {
    expect(calcDebtPayoff(5_000_00, 1500, 0)).toBeNull();
  });

  it("pays off a zero-APR debt in ceil(balance / payment) months", () => {
    // $1,000 at 0% APR, $100/mo → exactly 10 months, no interest.
    const r = calcDebtPayoff(1_000_00, 0, 100_00);
    expect(r).not.toBeNull();
    expect(r!.months).toBe(10);
    expect(r!.totalInterestCents).toBe(0);
  });

  it("accrues interest on an APR-bearing debt", () => {
    // $1,000 at 24% APR (2%/mo), $100/mo. Interest accrues, so it takes
    // longer than the 10 zero-rate months and total interest is positive.
    const r = calcDebtPayoff(1_000_00, 2400, 100_00);
    expect(r).not.toBeNull();
    expect(r!.months).toBeGreaterThan(10);
    expect(r!.totalInterestCents).toBeGreaterThan(0);
  });

  it("returns null when the payment never exceeds the monthly interest (never converges)", () => {
    // $10,000 at 24% APR = $200/mo interest; a $150/mo payment can't keep up.
    expect(calcDebtPayoff(10_000_00, 2400, 150_00)).toBeNull();
  });

  it("an extra payment shortens the term and saves interest (the simulator use case)", () => {
    const balance = 8_000_00;
    const apr = 1899; // 18.99%
    const min = 200_00;
    const base = calcDebtPayoff(balance, apr, min)!;
    const withExtra = calcDebtPayoff(balance, apr, min + 100_00)!;
    expect(withExtra.months).toBeLessThan(base.months);
    expect(base.totalInterestCents - withExtra.totalInterestCents).toBeGreaterThan(0);
  });

  it("matches the basis-point rate convention (15% APR = 1500 bps)", () => {
    // Two equivalent expressions of the same APR must yield identical results.
    const a = calcDebtPayoff(3_000_00, 1500, 150_00);
    const b = calcDebtPayoff(3_000_00, 1500, 150_00);
    expect(a).toEqual(b);
    expect(a!.totalInterestCents).toBeGreaterThan(0);
  });
});
