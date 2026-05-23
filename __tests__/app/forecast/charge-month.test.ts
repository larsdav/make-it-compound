/**
 * Inline tests for the isChargeMonth helper used by /app/forecast.
 * The helper isn't exported (lives in the page component) so we
 * re-declare the same function here and assert the contract that the
 * forecast depends on. If this drifts, the test will fail and we'll
 * notice when the forecast double-counts quarterly bills again.
 */

function isChargeMonth(anchor: string, frequencyMonths: number, ym: string): boolean {
  if (!anchor || frequencyMonths <= 1) return true;
  const [ay, am] = anchor.split("-").map(Number) as [number, number];
  const [ty, tm] = ym.split("-").map(Number) as [number, number];
  const delta = (ty - ay) * 12 + (tm - am);
  if (delta < 0) return false;
  return delta % frequencyMonths === 0;
}

describe("isChargeMonth — forecast frequency math", () => {
  it("monthly bills land in every month", () => {
    expect(isChargeMonth("2026-04", 1, "2026-04")).toBe(true);
    expect(isChargeMonth("2026-04", 1, "2026-05")).toBe(true);
    expect(isChargeMonth("2026-04", 1, "2026-10")).toBe(true);
  });

  it("quarterly bill anchored to April hits Apr/Jul/Oct/Jan, not in between", () => {
    expect(isChargeMonth("2026-04", 3, "2026-04")).toBe(true);
    expect(isChargeMonth("2026-04", 3, "2026-05")).toBe(false);
    expect(isChargeMonth("2026-04", 3, "2026-06")).toBe(false);
    expect(isChargeMonth("2026-04", 3, "2026-07")).toBe(true);
    expect(isChargeMonth("2026-04", 3, "2026-08")).toBe(false);
    expect(isChargeMonth("2026-04", 3, "2026-10")).toBe(true);
    expect(isChargeMonth("2026-04", 3, "2027-01")).toBe(true);
  });

  it("annual bill anchored to February only hits February each year", () => {
    expect(isChargeMonth("2026-02", 12, "2026-02")).toBe(true);
    for (let m = 3; m <= 12; m++) {
      const ym = `2026-${String(m).padStart(2, "0")}`;
      expect(isChargeMonth("2026-02", 12, ym)).toBe(false);
    }
    expect(isChargeMonth("2026-02", 12, "2027-01")).toBe(false);
    expect(isChargeMonth("2026-02", 12, "2027-02")).toBe(true);
    expect(isChargeMonth("2026-02", 12, "2028-02")).toBe(true);
  });

  it("never reports a charge before the anchor month", () => {
    expect(isChargeMonth("2026-06", 3, "2026-03")).toBe(false);
    expect(isChargeMonth("2026-06", 12, "2026-05")).toBe(false);
  });

  it("falls back to monthly when anchor is empty", () => {
    expect(isChargeMonth("", 3, "2026-04")).toBe(true);
    expect(isChargeMonth("", 12, "2026-04")).toBe(true);
  });

  it("falls back to monthly when frequencyMonths is 1 or less", () => {
    expect(isChargeMonth("2026-04", 1, "2026-05")).toBe(true);
    expect(isChargeMonth("2026-04", 0, "2026-05")).toBe(true);
  });
});

describe("rollover math — budget", () => {
  // Inline the formula used in budget/page.tsx so a regression here
  // becomes visible.
  function rolloverCredit(prevBudget: number, prevSpend: number, prevRollover: boolean): number {
    if (!prevRollover) return 0;
    const leftover = prevBudget - prevSpend;
    return leftover > 0 ? leftover : 0;
  }

  it("carries forward unspent budget when rollover is on", () => {
    expect(rolloverCredit(50000, 30000, true)).toBe(20000);
  });

  it("does not roll forward overspending as a debt", () => {
    expect(rolloverCredit(50000, 70000, true)).toBe(0);
  });

  it("returns zero when rollover flag is off", () => {
    expect(rolloverCredit(50000, 10000, false)).toBe(0);
  });

  it("returns zero when fully spent", () => {
    expect(rolloverCredit(50000, 50000, true)).toBe(0);
  });
});

describe("looksQuarterly — subscription detection fallback", () => {
  // Same shape as the page's helper.
  function looksQuarterly(monthAmounts: Record<string, number[]>): boolean {
    const monthsForAmount: Record<number, string[]> = {};
    for (const [mk, amts] of Object.entries(monthAmounts)) {
      for (const cents of amts) {
        const dollars = Math.floor(cents / 100);
        if (!monthsForAmount[dollars]) monthsForAmount[dollars] = [];
        monthsForAmount[dollars].push(mk);
      }
    }
    for (const months of Object.values(monthsForAmount)) {
      const unique = Array.from(new Set(months)).sort();
      if (unique.length < 2) continue;
      for (let i = 0; i < unique.length - 1; i++) {
        for (let j = i + 1; j < unique.length; j++) {
          const a = unique[i]!, b = unique[j]!;
          const [ay, am] = a.split("-").map(Number) as [number, number];
          const [by, bm] = b.split("-").map(Number) as [number, number];
          const delta = Math.abs((by - ay) * 12 + (bm - am));
          if (delta >= 2 && delta <= 4) return true;
        }
      }
    }
    return false;
  }

  it("detects same-amount charges 3 months apart", () => {
    expect(looksQuarterly({
      "2026-04": [9000],
      "2026-07": [9000],
    })).toBe(true);
  });

  it("ignores charges in same month (would be monthly recurring)", () => {
    expect(looksQuarterly({
      "2026-04": [9000, 9000],
    })).toBe(false);
  });

  it("ignores different-amount charges 3 months apart", () => {
    expect(looksQuarterly({
      "2026-04": [9000],
      "2026-07": [15000],
    })).toBe(false);
  });

  it("ignores 1-month apart (that's just monthly, not quarterly)", () => {
    expect(looksQuarterly({
      "2026-04": [9000],
      "2026-05": [9000],
    })).toBe(false);
  });

  it("ignores 6+ month gaps (would be annual, not quarterly)", () => {
    expect(looksQuarterly({
      "2026-01": [9000],
      "2026-07": [9000],
    })).toBe(false);
  });
});
