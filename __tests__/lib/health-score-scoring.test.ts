import { computeHealthScore, narrativeBand, type ScoreInputs } from "@/lib/health-score";

/** Baseline input; tests override the pieces they exercise. */
function inputs(over: Partial<ScoreInputs>): ScoreInputs {
  return {
    monthlyTakeHomeCents: 4_000_00,
    spentCents:           0,
    budgetedCents:        0,
    topCategories:        [],
    loggedIn:             false,
    manualAction:         false,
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

describe("narrative bands skew encouraging", () => {
  test("solid starts at 55, excellent at 75", () => {
    expect(narrativeBand(55)).toBe("solid");
    expect(narrativeBand(75)).toBe("excellent");
    expect(narrativeBand(54)).toBe("mixed");
  });
});
