import { budgetAlertTier, budgetAlertDedupeId } from "@/lib/budget/threshold-alerts";

describe("budgetAlertTier", () => {
  it("returns null for a non-positive envelope (no budget to cross)", () => {
    expect(budgetAlertTier(5000, 0, 90)).toBeNull();
    expect(budgetAlertTier(5000, -100, 90)).toBeNull();
    // Even zero spend against a zero envelope is not an alert.
    expect(budgetAlertTier(0, 0, 90)).toBeNull();
  });

  describe("warning threshold = 90", () => {
    const t = 90;
    it("is null just below the warning line", () => {
      expect(budgetAlertTier(8999, 10000, t)).toBeNull();
    });
    it("warns exactly at the threshold", () => {
      expect(budgetAlertTier(9000, 10000, t)).toBe("warning");
    });
    it("warns between threshold and 100%", () => {
      expect(budgetAlertTier(9999, 10000, t)).toBe("warning");
    });
    it("stays at warning when spend lands exactly on the limit (100% is not over)", () => {
      // Matches the budget page's `spent > budgetAmt` row math — exactly on the
      // limit is at 100%, not over, so the bell must not say "over budget".
      expect(budgetAlertTier(10000, 10000, t)).toBe("warning");
    });
    it("escalates to over only past 100%", () => {
      expect(budgetAlertTier(10001, 10000, t)).toBe("over");
    });
    it("stays over past 100%", () => {
      expect(budgetAlertTier(12500, 10000, t)).toBe("over");
    });
  });

  describe("warning threshold = 75", () => {
    it("is null below 75% and warns at/above it", () => {
      expect(budgetAlertTier(7499, 10000, 75)).toBeNull();
      expect(budgetAlertTier(7500, 10000, 75)).toBe("warning");
    });
  });

  describe("threshold = 100 means over-budget only", () => {
    it("never warns, and only fires over past 100% (exactly on the limit is not over)", () => {
      expect(budgetAlertTier(9999, 10000, 100)).toBeNull();
      expect(budgetAlertTier(10000, 10000, 100)).toBeNull();
      expect(budgetAlertTier(10001, 10000, 100)).toBe("over");
      expect(budgetAlertTier(20000, 10000, 100)).toBe("over");
    });
  });

  it("counts the rollover-credited envelope (caller passes amount + rollover)", () => {
    // $100 limit + $50 carried = $150 envelope; $140 spent is 93% → warning, not over.
    expect(budgetAlertTier(14000, 15000, 90)).toBe("warning");
  });
});

describe("budgetAlertDedupeId", () => {
  it("is stable per (tier, category, month) so an alert fires at most once", () => {
    expect(budgetAlertDedupeId("warning", "cat_abc", "2026-06")).toBe("budget-warning-cat_abc-2026-06");
    expect(budgetAlertDedupeId("over", "cat_abc", "2026-06")).toBe("budget-over-cat_abc-2026-06");
  });

  it("separates the warning and over one-shots for the same category/month", () => {
    const warn = budgetAlertDedupeId("warning", "cat_x", "2026-06");
    const over = budgetAlertDedupeId("over", "cat_x", "2026-06");
    expect(warn).not.toBe(over);
  });

  it("separates months so a new month re-arms the alert", () => {
    expect(budgetAlertDedupeId("over", "cat_x", "2026-06")).not.toBe(
      budgetAlertDedupeId("over", "cat_x", "2026-07"),
    );
  });
});
