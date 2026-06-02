import {
  classifyDebt,
  computeFreedom,
  yearsToTarget,
  TOXIC_APR_THRESHOLD_BPS,
  type FreedomDebt,
} from "@/lib/freedom";

const TODAY = new Date(Date.UTC(2026, 0, 1)); // 2026-01-01

function debt(over: Partial<FreedomDebt>): FreedomDebt {
  return {
    id: "d1",
    type: "credit_card",
    balanceCents: 500_000,
    aprBps: 2200,
    minPaymentCents: 10_000,
    ...over,
  };
}

describe("classifyDebt", () => {
  test("consumer types are always toxic", () => {
    expect(classifyDebt(debt({ type: "credit_card", aprBps: 0 }))).toBe("payoff");
    expect(classifyDebt(debt({ type: "personal", aprBps: 0 }))).toBe("payoff");
    expect(classifyDebt(debt({ type: "medical", aprBps: 0 }))).toBe("payoff");
  });

  test("mortgage is always strategic, even at high APR", () => {
    expect(classifyDebt(debt({ type: "mortgage", aprBps: 9000 }))).toBe("strategic");
  });

  test("gray types split on the APR threshold", () => {
    expect(classifyDebt(debt({ type: "auto", aprBps: TOXIC_APR_THRESHOLD_BPS }))).toBe("payoff");
    expect(classifyDebt(debt({ type: "auto", aprBps: TOXIC_APR_THRESHOLD_BPS - 1 }))).toBe("strategic");
    expect(classifyDebt(debt({ type: "student_loan", aprBps: 400 }))).toBe("strategic");
  });

  test("explicit treatment overrides type + APR", () => {
    expect(classifyDebt(debt({ type: "mortgage", treatment: "payoff" }))).toBe("payoff");
    expect(classifyDebt(debt({ type: "credit_card", treatment: "strategic" }))).toBe("strategic");
  });
});

describe("computeFreedom — phase detection", () => {
  const baseFi = {
    monthlyIncomeCents: 600_000,
    monthlySpendingCents: 400_000,
    investableNetWorthCents: 0,
    monthlyWealthContributionCents: 100_000,
    extraDebtPaymentCents: 0,
    today: TODAY,
  };

  test("toxic debt → debt_payoff hero", () => {
    const r = computeFreedom({ ...baseFi, debts: [debt({ balanceCents: 500_000 })] });
    expect(r.phase).toBe("debt_payoff");
    expect(r.freedomKind).toBe("debt_free");
    expect(r.debtFree).not.toBeNull();
    expect(r.freedomDate).toBe(r.debtFree!.date);
  });

  test("only a mortgage (good debt) → wealth_building, NOT trapped in payoff", () => {
    const r = computeFreedom({
      ...baseFi,
      debts: [debt({ type: "mortgage", balanceCents: 40_000_000, aprBps: 350, minPaymentCents: 200_000 })],
    });
    expect(r.phase).toBe("wealth_building");
    expect(r.freedomKind).toBe("financial_independence");
    expect(r.strategicDebtCents).toBe(40_000_000);
    expect(r.toxicDebtCents).toBe(0);
    // FI view is populated and is the hero.
    expect(r.financialIndependence).not.toBeNull();
    expect(r.freedomDate).toBe(r.financialIndependence!.date);
  });

  test("both views stay populated regardless of phase (toggle never hidden)", () => {
    const r = computeFreedom({ ...baseFi, debts: [debt({ balanceCents: 300_000 })] });
    expect(r.debtFree).not.toBeNull();
    expect(r.financialIndependence).not.toBeNull();
  });
});

describe("computeFreedom — debt-free projection", () => {
  test("extra payment shortens payoff and saves interest", () => {
    const debts = [debt({ balanceCents: 1_000_000, aprBps: 2400, minPaymentCents: 30_000 })];
    const slow = computeFreedom({
      debts, extraDebtPaymentCents: 0,
      monthlyIncomeCents: 500_000, monthlySpendingCents: 300_000,
      investableNetWorthCents: 0, monthlyWealthContributionCents: 0, today: TODAY,
    });
    const fast = computeFreedom({
      debts, extraDebtPaymentCents: 50_000,
      monthlyIncomeCents: 500_000, monthlySpendingCents: 300_000,
      investableNetWorthCents: 0, monthlyWealthContributionCents: 0, today: TODAY,
    });
    expect(fast.debtFree!.months).toBeLessThan(slow.debtFree!.months);
    expect(fast.debtFree!.interestSavedVsMinimumCents).toBeGreaterThan(0);
  });

  test("avalanche retires the highest-APR debt first", () => {
    const debts = [
      debt({ id: "low", type: "auto", balanceCents: 200_000, aprBps: 700, minPaymentCents: 5_000 }),
      debt({ id: "high", type: "credit_card", balanceCents: 200_000, aprBps: 2600, minPaymentCents: 5_000 }),
    ];
    const r = computeFreedom({
      debts, extraDebtPaymentCents: 40_000,
      monthlyIncomeCents: 500_000, monthlySpendingCents: 300_000,
      investableNetWorthCents: 0, monthlyWealthContributionCents: 0, today: TODAY,
    });
    expect(r.debtFree!.payoffOrder[0]).toBe("high");
  });

  test("no toxic debt → debtFree is null", () => {
    const r = computeFreedom({
      debts: [], extraDebtPaymentCents: 0,
      monthlyIncomeCents: 500_000, monthlySpendingCents: 300_000,
      investableNetWorthCents: 1_000_000, monthlyWealthContributionCents: 100_000, today: TODAY,
    });
    expect(r.debtFree).toBeNull();
    expect(r.phase).toBe("wealth_building");
  });
});

describe("computeFreedom — FI number", () => {
  test("FI number is 25x annual spend at the 4% rule", () => {
    const r = computeFreedom({
      debts: [], extraDebtPaymentCents: 0,
      monthlyIncomeCents: 800_000, monthlySpendingCents: 400_000,
      investableNetWorthCents: 0, monthlyWealthContributionCents: 200_000, today: TODAY,
    });
    // 400_000/mo → 4,800,000/yr → ÷0.04 = 120,000,000
    expect(r.financialIndependence!.fiNumberCents).toBe(120_000_000);
  });
});

describe("yearsToTarget", () => {
  test("already at target → 0 years", () => {
    expect(yearsToTarget(100_000, 1_000, 100_000, 0.05)).toBe(0);
  });

  test("no contribution and below target → null (never reaches)", () => {
    expect(yearsToTarget(0, 0, 100_000, 0.05)).toBeNull();
  });

  test("zero return → linear months", () => {
    // need 120k, have 0, 10k/mo → 12 months → 1 year
    expect(yearsToTarget(0, 10_000, 120_000, 0)).toBeCloseTo(1, 5);
  });

  test("positive return reaches target faster than linear", () => {
    const linear = yearsToTarget(0, 10_000, 1_200_000, 0)!;
    const compounded = yearsToTarget(0, 10_000, 1_200_000, 0.07)!;
    expect(compounded).toBeLessThan(linear);
  });
});
