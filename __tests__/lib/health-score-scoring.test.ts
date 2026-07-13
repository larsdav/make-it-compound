import {
  computeHealthScore,
  narrativeBand,
  scoreWindowFor,
  prorateMonthlyCents,
  parseStoredComponents,
  MIN_MTD_DAYS,
  type ScoreExplanation,
  type ScoreInputs,
} from "@/lib/health-score";

/** Baseline input; tests override the pieces they exercise. All money figures
 *  are WINDOW amounts (the caller window-normalizes monthly figures). */
function inputs(over: Partial<ScoreInputs>): ScoreInputs {
  return {
    takeHomeCents: 1_000_00,
    spentCents:    0,
    budgetedCents: 0,
    topCategories: [],
    loggedIn:      false,
    manualAction:  false,
    ...over,
  };
}

describe("health-score spending factor (forgiving curve)", () => {
  test("under or up to 10% over budget earns full marks", () => {
    expect(computeHealthScore(inputs({ spentCents: 90_00, budgetedCents: 100_00 })).components.spendingVsBudget).toBe(25);
    expect(computeHealthScore(inputs({ spentCents: 110_00, budgetedCents: 100_00 })).components.spendingVsBudget).toBe(25);
  });

  test("moderate overshoot scales down but keeps a floor of 5", () => {
    // 17% over → 25 - (0.07/0.30)*20 = 20.3 → 20.
    expect(computeHealthScore(inputs({ spentCents: 117_00, budgetedCents: 100_00 })).components.spendingVsBudget).toBe(20);
    // 40%+ over never drops below 5.
    expect(computeHealthScore(inputs({ spentCents: 200_00, budgetedCents: 100_00 })).components.spendingVsBudget).toBe(5);
  });
});

describe("health-score category factor (partial credit)", () => {
  const cat = (spent: number, budgeted: number) => ({ name: "x", spent, budgeted });

  test("all three under budget tops out at 25", () => {
    const c = computeHealthScore(inputs({ topCategories: [cat(8, 10), cat(8, 10), cat(8, 10)] })).components;
    expect(c.categoryConsistency).toBe(25);
  });

  test("narrow overshoot earns partial credit, heavy overshoot keeps a floor", () => {
    // under(8) + narrow ≤15% over(5) + heavy over(2) = 15.
    const c = computeHealthScore(inputs({
      topCategories: [cat(8, 10), cat(11, 10), cat(20, 10)],
    })).components;
    expect(c.categoryConsistency).toBe(15);
  });
});

describe("health-score engagement factor", () => {
  test("a login alone is worth 20, a manual action 25", () => {
    expect(computeHealthScore(inputs({ loggedIn: true })).components.engagement).toBe(20);
    expect(computeHealthScore(inputs({ manualAction: true })).components.engagement).toBe(25);
    expect(computeHealthScore(inputs({})).components.engagement).toBe(0);
  });
});

describe("scoring window (month-to-date pace)", () => {
  test("a mid-month Monday grades the month so far", () => {
    const w = scoreWindowFor("2026-07-13");
    expect(w).toEqual({
      windowStart: "2026-07-01",
      windowEnd:   "2026-07-13",
      windowDays:  12,
      basis:       "month_to_date",
    });
  });

  test("an early-month Monday grades the previous full month", () => {
    expect(MIN_MTD_DAYS).toBe(7);
    // Monday 2026-08-03 — only 2 elapsed days in August.
    const w = scoreWindowFor("2026-08-03");
    expect(w).toEqual({
      windowStart: "2026-07-01",
      windowEnd:   "2026-08-01",
      windowDays:  31,
      basis:       "previous_month",
    });
    // Monday on the 1st (elapsed 0) → previous month, incl. across a year edge.
    const y = scoreWindowFor("2027-01-04");
    expect(y.windowStart).toBe("2026-12-01");
    expect(y.basis).toBe("previous_month");
  });

  test("prorateMonthlyCents scales by elapsed days over that month's length", () => {
    const mtd = scoreWindowFor("2026-07-13"); // 12 of 31 days
    expect(prorateMonthlyCents(310_000, mtd)).toBe(120_000);
    // A previous_month window prorates to exactly the monthly figure.
    const prev = scoreWindowFor("2026-08-03");
    expect(prorateMonthlyCents(459_373, prev)).toBe(459_373);
    expect(prorateMonthlyCents(0, mtd)).toBe(0);
  });
});

describe("savingsRatePct surfaced for the explanation", () => {
  test("known income yields the rounded real rate; unknown yields null", () => {
    // saved 200 of 1000 → 20%.
    expect(computeHealthScore(inputs({ spentCents: 800_00 })).savingsRatePct).toBe(20);
    expect(computeHealthScore(inputs({ takeHomeCents: 0 })).savingsRatePct).toBeNull();
  });
});

describe("parseStoredComponents (stored JSON split)", () => {
  test("pre-2026-07-13 rows (four bare keys) parse with a null explanation", () => {
    const { components, explanation } = parseStoredComponents(
      '{"spendingVsBudget":5,"savingsRate":5,"categoryConsistency":12,"engagement":25}',
    );
    expect(components).toEqual({ spendingVsBudget: 5, savingsRate: 5, categoryConsistency: 12, engagement: 25 });
    expect(explanation).toBeNull();
  });

  test("rows with persisted inputs split into components + explanation", () => {
    const exp: ScoreExplanation = {
      v: 1,
      windowDays: 12,
      windowStart: "2026-07-01",
      windowEnd: "2026-07-13",
      basis: "month_to_date",
      spentCents: 211_934,
      budgetCents: 177_821,
      takeHomeCents: 237_096,
      pretaxCents: 0,
      savingsRatePct: 4,
      topCategories: [{ name: "Car Payment", spentCents: 57_032, budgetedCents: 0 }],
      topTransactions: [{ date: "2026-07-08", label: "Fifth Third Bank Web Pay", amountCents: 57_032, categoryName: "Car Payment" }],
      method: "pay_yourself_first",
      pyfTransferStatus: "not_detected",
      loggedIn: true,
      manualAction: true,
    };
    const stored = JSON.stringify({
      spendingVsBudget: 5, savingsRate: 5, categoryConsistency: 12, engagement: 25,
      inputs: exp,
    });
    const { components, explanation } = parseStoredComponents(stored);
    expect(components).toEqual({ spendingVsBudget: 5, savingsRate: 5, categoryConsistency: 12, engagement: 25 });
    expect(explanation).toEqual(exp);
  });
});

describe("narrative bands skew encouraging", () => {
  test("solid starts at 55, excellent at 75", () => {
    expect(narrativeBand(55)).toBe("solid");
    expect(narrativeBand(75)).toBe("excellent");
    expect(narrativeBand(54)).toBe("mixed");
  });
});
