/**
 * Tests for lib/merchants/variable-spend — the gate that keeps Amazon /
 * Walmart / Target out of the recurring detector even when they appear in
 * 3+ months of history. Without this, the cash-flow forecast would inflate
 * itself with phantom shopping bills.
 */
import {
  isKnownVariableSpend,
  hasUnstableAmounts,
  isMultiCategoryRetailer,
  multiCategoryRetailerDefaults,
} from "@/lib/merchants/variable-spend";

describe("isKnownVariableSpend", () => {
  it.each([
    "AMAZON",
    "AMZN MKTP US",
    "WALMART",
    "TARGET",
    "COSTCO",
    "VENMO",
    "PAYPAL",
    "ZELLE",
    "HOME DEPOT",
  ])("flags %s as variable spend", (key) => {
    expect(isKnownVariableSpend(key)).toBe(true);
  });

  it("does not flag true subscriptions", () => {
    expect(isKnownVariableSpend("NETFLIX")).toBe(false);
    expect(isKnownVariableSpend("SPOTIFY")).toBe(false);
    expect(isKnownVariableSpend("CHATGPT")).toBe(false);
  });

  it("returns false on empty input", () => {
    expect(isKnownVariableSpend("")).toBe(false);
  });
});

describe("isMultiCategoryRetailer", () => {
  it.each(["AMAZON", "AMZN MKTP US", "WALMART", "TARGET", "EBAY", "ETSY"])(
    "flags everything-store %s",
    (key) => {
      expect(isMultiCategoryRetailer(key)).toBe(true);
    },
  );

  it("does NOT flag single-category stores (they keep their blanket rule)", () => {
    // These are variable in AMOUNT but reliably one category.
    expect(isMultiCategoryRetailer("WHOLE FOODS")).toBe(false);
    expect(isMultiCategoryRetailer("KROGER")).toBe(false);
    expect(isMultiCategoryRetailer("COSTCO")).toBe(false);
  });

  it("does not flag payment networks or empty input", () => {
    expect(isMultiCategoryRetailer("VENMO")).toBe(false);
    expect(isMultiCategoryRetailer("")).toBe(false);
  });

  it("defaults are a strict subset of the variable-spend list", () => {
    for (const key of multiCategoryRetailerDefaults()) {
      expect(isKnownVariableSpend(key)).toBe(true);
    }
  });
});

describe("hasUnstableAmounts", () => {
  it("flags wide spreads (Amazon-like)", () => {
    // $50, $200, $35, $450 — max/min = 12.86 > 4
    expect(hasUnstableAmounts([5000, 20000, 3500, 45000])).toBe(true);
  });

  it("passes stable subscriptions", () => {
    // $9.99 → $14.99 — max/min = 1.5
    expect(hasUnstableAmounts([999, 999, 1499, 1499, 1499])).toBe(false);
  });

  it("passes a quarterly bill with one price bump", () => {
    // $79 → $79 → $89 — max/min = 1.13
    expect(hasUnstableAmounts([7900, 7900, 8900])).toBe(false);
  });

  it("ignores sub-$5 noise — a small fee shouldn't trip the gate alone", () => {
    // One $200 charge + a $0.50 cents-back microtransaction → max/min would
    // be 400× if we used raw min, but we filter < $5 first.
    expect(hasUnstableAmounts([20000, 50, 20000, 19500])).toBe(false);
  });

  it("returns false on too few data points", () => {
    expect(hasUnstableAmounts([])).toBe(false);
    expect(hasUnstableAmounts([10000])).toBe(false);
  });

  it("keeps a recurring sub even when an annual outlier blows up the spread", () => {
    // $9.99 monthly × 3 + a one-off $99 annual promo. Old max/min=10 gate
    // would drop it; modal cluster still finds the $9.99 dominant group.
    expect(hasUnstableAmounts([999, 999, 999, 9999])).toBe(false);
  });

  it("keeps a yearly insurance bill with three-year price creep", () => {
    // $1200 → $1300 → $1400 — all within 20% of the median.
    expect(hasUnstableAmounts([120000, 130000, 140000])).toBe(false);
  });

  it("flags two-bucket retailers (Costco pattern)", () => {
    // Equal split between $50 and $200 — no dominant cluster.
    expect(hasUnstableAmounts([5000, 5000, 20000, 20000])).toBe(true);
  });
});
