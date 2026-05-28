/**
 * Tests for resolvePfc — the Plaid PFC primary/detailed → user-category
 * mapping. Pure function, no env mocks needed.
 */
import { resolvePfc } from "@/lib/categories/pfc-mapping";

const defaultCategories = new Map<string, string>([
  ["Paycheck",          "cat-paycheck"],
  ["Other Income",      "cat-other-inc"],
  ["Groceries",         "cat-groceries"],
  ["Coffee",            "cat-coffee"],
  ["Restaurants",       "cat-restaurants"],
  ["Gas",               "cat-gas"],
  ["Rideshare",         "cat-rideshare"],
  ["Rent / Mortgage",   "cat-rent"],
  ["Internet / Phone",  "cat-internet"],
  ["Utilities",         "cat-utilities"],
  ["Streaming",         "cat-streaming"],
  ["Entertainment",     "cat-entertainment"],
  ["Travel",            "cat-travel"],
  ["Shopping",          "cat-shopping"],
  ["Pharmacy",          "cat-pharmacy"],
  ["Personal Care",     "cat-personal"],
  ["Gym",               "cat-gym"],
]);

describe("resolvePfc — detailed code precedence", () => {
  it("INCOME_WAGES maps to Paycheck", () => {
    expect(resolvePfc("INCOME", "INCOME_WAGES", defaultCategories)?.categoryName).toBe("Paycheck");
  });

  it("INCOME_TAX_REFUND maps to Other Income (not Paycheck)", () => {
    expect(resolvePfc("INCOME", "INCOME_TAX_REFUND", defaultCategories)?.categoryName).toBe("Other Income");
  });

  it("FOOD_AND_DRINK_GROCERIES maps to Groceries, not Restaurants", () => {
    expect(resolvePfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", defaultCategories)?.categoryName).toBe("Groceries");
  });

  it("FOOD_AND_DRINK_COFFEE maps to Coffee", () => {
    expect(resolvePfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE", defaultCategories)?.categoryName).toBe("Coffee");
  });

  it("FOOD_AND_DRINK_FAST_FOOD maps to Restaurants", () => {
    expect(resolvePfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_FAST_FOOD", defaultCategories)?.categoryName).toBe("Restaurants");
  });

  it("TRANSPORTATION_GAS maps to Gas", () => {
    expect(resolvePfc("TRANSPORTATION", "TRANSPORTATION_GAS", defaultCategories)?.categoryName).toBe("Gas");
  });

  it("RENT_AND_UTILITIES_INTERNET_AND_CABLE maps to Internet / Phone", () => {
    expect(resolvePfc("RENT_AND_UTILITIES", "RENT_AND_UTILITIES_INTERNET_AND_CABLE", defaultCategories)?.categoryName)
      .toBe("Internet / Phone");
  });
});

describe("resolvePfc — primary fallback", () => {
  it("falls through to GENERAL_MERCHANDISE → Shopping when detailed has no specific mapping", () => {
    expect(resolvePfc("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_OTHER", defaultCategories)?.categoryName)
      .toBe("Shopping");
  });

  it("bare INCOME (no detailed) falls back to Other Income", () => {
    expect(resolvePfc("INCOME", null, defaultCategories)?.categoryName).toBe("Other Income");
  });
});

describe("resolvePfc — null / unmapped cases", () => {
  it("returns null for unknown primary", () => {
    expect(resolvePfc("BANK_FEES", "BANK_FEES_OVERDRAFT_FEES", defaultCategories)).toBeNull();
  });

  it("returns null when both primary and detailed are null", () => {
    expect(resolvePfc(null, null, defaultCategories)).toBeNull();
  });

  it("returns null when mapped category name is not in user's category set", () => {
    // User has no "Paycheck" — they renamed it. Mapping must fall through.
    const userCats = new Map([["Income", "x"]]);
    expect(resolvePfc("INCOME", "INCOME_WAGES", userCats)).toBeNull();
  });
});

describe("resolvePfc — sign guard", () => {
  // Plaid convention: amount_cents > 0 = outflow (expense), < 0 = inflow (income).
  // PFC sometimes mis-tags ordinary charges (e.g. an Anthropic subscription) as
  // primary=INCOME — the sign guard refuses income mappings on outflows so they
  // fall through to AI instead of landing in Other Income.

  it("refuses Other Income mapping when amount is positive (outflow)", () => {
    expect(resolvePfc("INCOME", null, defaultCategories, 2000)).toBeNull();
  });

  it("refuses Paycheck mapping when amount is positive (outflow)", () => {
    expect(resolvePfc("INCOME", "INCOME_WAGES", defaultCategories, 5000)).toBeNull();
  });

  it("allows Other Income mapping when amount is negative (inflow)", () => {
    expect(resolvePfc("INCOME", null, defaultCategories, -2000)?.categoryName)
      .toBe("Other Income");
  });

  it("allows Paycheck mapping when amount is negative (inflow)", () => {
    expect(resolvePfc("INCOME", "INCOME_WAGES", defaultCategories, -150000)?.categoryName)
      .toBe("Paycheck");
  });

  it("refuses expense mapping when amount is negative (inflow / refund)", () => {
    // A Groceries refund shouldn't be auto-bucketed into Groceries — sign disagrees.
    expect(resolvePfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", defaultCategories, -1500))
      .toBeNull();
  });

  it("allows expense mapping when amount is positive (outflow)", () => {
    expect(resolvePfc("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", defaultCategories, 1500)?.categoryName)
      .toBe("Groceries");
  });

  it("skips sign guard when amount is omitted (back-compat)", () => {
    expect(resolvePfc("INCOME", null, defaultCategories)?.categoryName).toBe("Other Income");
  });

  it("skips sign guard when amount is zero", () => {
    expect(resolvePfc("INCOME", null, defaultCategories, 0)?.categoryName).toBe("Other Income");
  });
});
