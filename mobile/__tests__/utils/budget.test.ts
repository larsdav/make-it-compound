/**
 * Shared budget math. Status values are the BudgetProgressBar contract
 * ("under" | "warning" | "over"), thresholds 75 / 100.
 */

import { describe, expect, it } from "vitest";
import { calcPercentUsed, getBudgetStatus } from "@compound/shared";

describe("calcPercentUsed", () => {
  it("returns 0 when spent is 0", () => {
    expect(calcPercentUsed(0, 50000)).toBe(0);
  });

  it("returns 100 when spent equals budgeted", () => {
    expect(calcPercentUsed(50000, 50000)).toBe(100);
  });

  it("returns > 100 when overspent", () => {
    expect(calcPercentUsed(60000, 50000)).toBe(120);
  });

  it("treats spending against a zero budget as fully used", () => {
    expect(calcPercentUsed(10000, 0)).toBe(100);
    expect(calcPercentUsed(0, 0)).toBe(0);
  });
});

describe("getBudgetStatus", () => {
  it("returns under when < 75% spent", () => {
    expect(getBudgetStatus(30000, 50000)).toBe("under");
  });

  it("returns warning when 75–99% spent", () => {
    expect(getBudgetStatus(40000, 50000)).toBe("warning");
    expect(getBudgetStatus(37500, 50000)).toBe("warning"); // 75% boundary
  });

  it("returns over when >= 100% spent", () => {
    expect(getBudgetStatus(50000, 50000)).toBe("over");
    expect(getBudgetStatus(60000, 50000)).toBe("over");
  });
});
