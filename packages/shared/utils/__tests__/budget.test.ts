import { calcPercentUsed, getBudgetStatus } from "../budget";

describe("calcPercentUsed", () => {
  it("computes percent of envelope used", () => {
    expect(calcPercentUsed(5000, 10000)).toBe(50);
    expect(calcPercentUsed(10000, 10000)).toBe(100);
    expect(calcPercentUsed(15000, 10000)).toBe(150);
  });

  it("treats a zero budget with spending as fully used", () => {
    expect(calcPercentUsed(1, 0)).toBe(100);
    expect(calcPercentUsed(0, 0)).toBe(0);
  });

  it("clamps negative spend (refund-heavy months) to 0", () => {
    expect(calcPercentUsed(-500, 10000)).toBe(0);
  });
});

describe("getBudgetStatus", () => {
  it("matches the BudgetProgressBar thresholds", () => {
    expect(getBudgetStatus(7400, 10000)).toBe("under");
    expect(getBudgetStatus(7500, 10000)).toBe("warning");
    expect(getBudgetStatus(9999, 10000)).toBe("warning");
    expect(getBudgetStatus(10000, 10000)).toBe("over");
    expect(getBudgetStatus(20000, 10000)).toBe("over");
  });
});
