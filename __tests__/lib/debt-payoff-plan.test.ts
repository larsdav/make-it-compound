import {
  simulateDebtPayoff,
  MAX_PAYOFF_MONTHS,
  type DebtInput,
} from "@/lib/calculators/debt-payoff-plan";

// The two default debts the marketing calculator ships with — a high-APR
// small balance and a low-APR large balance, which makes the avalanche vs
// snowball ordering observable.
const CARD: DebtInput = { balance: 5000, apr: 22.99, minPayment: 150 };
const CAR: DebtInput = { balance: 12000, apr: 6.5, minPayment: 320 };

describe("simulateDebtPayoff", () => {
  it("returns an immediate zero result for no debts / all-zero balances", () => {
    expect(simulateDebtPayoff([], 100, "avalanche")).toEqual({
      months: 0,
      totalInterest: 0,
      firstDebtPaidOffMonth: null,
    });
    expect(
      simulateDebtPayoff([{ balance: 0, apr: 20, minPayment: 50 }], 100, "snowball").months,
    ).toBe(0);
  });

  it("pays off a zero-APR debt with no interest in ceil(balance/payment) months", () => {
    const r = simulateDebtPayoff([{ balance: 1000, apr: 0, minPayment: 100 }], 0, "minimum");
    expect(r.months).toBe(10);
    expect(r.totalInterest).toBe(0);
  });

  it("accrues monthly-compounded interest (APR/12) — first month's interest sanity", () => {
    // $5,000 at 22.99% → month-1 interest = 5000 × 0.2299/12 ≈ $95.79. Paying
    // the whole (balance + interest) off in month 1 isolates exactly one
    // month of accrual.
    const r = simulateDebtPayoff([{ balance: 5000, apr: 22.99, minPayment: 6000 }], 0, "minimum");
    expect(r.months).toBe(1);
    expect(r.totalInterest).toBe(Math.round(5000 * (22.99 / 100 / 12)));
  });

  it("avalanche targets the highest APR first; snowball the smallest balance first", () => {
    // Same balance ordering as APR ordering would hide the difference — use
    // debts where the smallest balance carries the LOWEST rate.
    const debts: DebtInput[] = [
      { balance: 2000, apr: 5, minPayment: 50 }, // smallest balance, lowest APR → snowball's target
      { balance: 9000, apr: 24, minPayment: 200 }, // highest APR → avalanche's target
    ];
    const snowball = simulateDebtPayoff(debts, 300, "snowball");
    const avalanche = simulateDebtPayoff(debts, 300, "avalanche");

    // Snowball clears its first (small) debt sooner — the "quick win".
    expect(snowball.firstDebtPaidOffMonth).not.toBeNull();
    expect(avalanche.firstDebtPaidOffMonth).not.toBeNull();
    expect(snowball.firstDebtPaidOffMonth!).toBeLessThan(avalanche.firstDebtPaidOffMonth!);

    // Avalanche never pays more total interest than snowball.
    expect(avalanche.totalInterest).toBeLessThanOrEqual(snowball.totalInterest);
    expect(avalanche.totalInterest).toBeLessThan(snowball.totalInterest); // strict here: big rate gap
  });

  it("both strategies with extra beat minimums-only, and avalanche ≤ snowball on interest", () => {
    const debts = [CARD, CAR];
    const minimum = simulateDebtPayoff(debts, 0, "minimum");
    const snowball = simulateDebtPayoff(debts, 200, "snowball");
    const avalanche = simulateDebtPayoff(debts, 200, "avalanche");

    expect(minimum.months).not.toBeNull();
    expect(snowball.months!).toBeLessThan(minimum.months!);
    expect(avalanche.months!).toBeLessThan(minimum.months!);
    expect(snowball.totalInterest).toBeLessThan(minimum.totalInterest);
    expect(avalanche.totalInterest).toBeLessThanOrEqual(snowball.totalInterest);
  });

  it("freed minimums cascade: a strategy with 0 extra still beats minimums-only", () => {
    const debts = [CARD, CAR];
    const minimum = simulateDebtPayoff(debts, 0, "minimum");
    const avalanche = simulateDebtPayoff(debts, 0, "avalanche");
    // Same total budget, but once a debt dies its minimum rolls to the target.
    expect(avalanche.months!).toBeLessThanOrEqual(minimum.months!);
    expect(avalanche.totalInterest).toBeLessThanOrEqual(minimum.totalInterest);
  });

  it("returns months: null instead of looping forever when payments can't outpace interest", () => {
    // $10,000 at 24% accrues $200/mo; a $150 minimum never converges.
    const r = simulateDebtPayoff([{ balance: 10_000, apr: 24, minPayment: 150 }], 0, "minimum");
    expect(r.months).toBeNull();
    expect(r.totalInterest).toBeGreaterThan(0);
  });

  it(`caps the simulation at ${MAX_PAYOFF_MONTHS} months`, () => {
    expect(MAX_PAYOFF_MONTHS).toBe(600);
  });
});
