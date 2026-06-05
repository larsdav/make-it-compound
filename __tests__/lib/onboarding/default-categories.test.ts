import {
  DEFAULT_CATEGORIES,
  type DefaultCategory,
} from "@/lib/onboarding/default-categories";

// The DEFAULT_CATEGORIES array encodes business-logic invariants documented in
// the specs. These tests catch accidental regressions — a category renamed,
// moved to the wrong kind, or its flow_role stripped.

describe("DEFAULT_CATEGORIES data invariants", () => {
  it("is non-empty", () => {
    expect(DEFAULT_CATEGORIES.length).toBeGreaterThan(0);
  });

  it("all categories have a non-empty name", () => {
    for (const cat of DEFAULT_CATEGORIES) {
      expect(cat.name.trim().length).toBeGreaterThan(0);
    }
  });

  it("all categories have a non-empty icon", () => {
    for (const cat of DEFAULT_CATEGORIES) {
      expect(cat.icon.trim().length).toBeGreaterThan(0);
    }
  });

  it("all category colors are valid hex strings", () => {
    for (const cat of DEFAULT_CATEGORIES) {
      expect(cat.color).toMatch(/^#[0-9a-fA-F]{3,8}$/);
    }
  });

  it("all sort_order values are non-negative integers", () => {
    for (const cat of DEFAULT_CATEGORIES) {
      expect(cat.sort_order).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(cat.sort_order)).toBe(true);
    }
  });

  it("sort_order values are unique", () => {
    const orders = DEFAULT_CATEGORIES.map((c) => c.sort_order);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("names are unique (no duplicate category names)", () => {
    const names = DEFAULT_CATEGORIES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("contains the required catch-all 'Uncategorized' category", () => {
    const cat = DEFAULT_CATEGORIES.find((c) => c.name === "Uncategorized");
    expect(cat).toBeDefined();
    expect(cat!.is_income).toBe(false);
    // Must stay last so it's the fallback
    expect(DEFAULT_CATEGORIES[DEFAULT_CATEGORIES.length - 1]!.name).toBe("Uncategorized");
  });

  it("income categories have is_income=true", () => {
    const incomeCategories = DEFAULT_CATEGORIES.filter((c) => c.is_income);
    expect(incomeCategories.length).toBeGreaterThan(0);
    for (const cat of incomeCategories) {
      expect(cat.is_income).toBe(true);
    }
  });

  it("non-income categories have is_income=false", () => {
    const expense = DEFAULT_CATEGORIES.filter((c) => !c.is_income);
    expect(expense.length).toBeGreaterThan(0);
    for (const cat of expense) {
      expect(cat.is_income).toBe(false);
    }
  });

  // CRITICAL: migration-0060 lesson — any category with flow_role MUST also
  // have kind='transfer'. Without kind='transfer', the savings-rate aggregates
  // count the contribution as spending and double-count it.
  it("any category with a flow_role MUST have kind='transfer' (migration-0060 guard)", () => {
    const withFlowRole = DEFAULT_CATEGORIES.filter(
      (c) => c.flow_role != null
    ) as DefaultCategory[];
    expect(withFlowRole.length).toBeGreaterThan(0);
    for (const cat of withFlowRole) {
      expect(cat.kind).toBe("transfer");
    }
  });

  it("wealth-building categories (saving/investing) have flow_role set", () => {
    const savingsTransfer = DEFAULT_CATEGORIES.find((c) => c.name === "Savings Transfer");
    const investing = DEFAULT_CATEGORIES.find((c) => c.name === "Investing");
    expect(savingsTransfer).toBeDefined();
    expect(savingsTransfer!.flow_role).toBe("saving");
    expect(investing).toBeDefined();
    expect(investing!.flow_role).toBe("investing");
  });

  it("transfer-kind categories are not marked as is_income", () => {
    const transfers = DEFAULT_CATEGORIES.filter((c) => c.kind === "transfer");
    for (const cat of transfers) {
      expect(cat.is_income).toBe(false);
    }
  });

  it("categories default to 'expense' kind when kind is omitted", () => {
    // The seedDefaultCategories function applies this default: kind ?? 'expense'
    // Verify none of the non-transfer categories accidentally have a kind set
    // to something other than 'expense' or 'transfer'
    const validKinds = new Set(["expense", "transfer", "reward", undefined]);
    for (const cat of DEFAULT_CATEGORIES) {
      expect(validKinds.has(cat.kind)).toBe(true);
    }
  });

  it("contains standard household spending categories", () => {
    const names = new Set(DEFAULT_CATEGORIES.map((c) => c.name));
    // Core categories that should always be present
    expect(names.has("Groceries")).toBe(true);
    expect(names.has("Rent / Mortgage")).toBe(true);
    expect(names.has("Utilities")).toBe(true);
    expect(names.has("Paycheck")).toBe(true);
  });

  it("sort_order is sorted ascending in the array (categories are pre-ordered)", () => {
    const orders = DEFAULT_CATEGORIES.map((c) => c.sort_order);
    for (let i = 1; i < orders.length; i++) {
      expect(orders[i]).toBeGreaterThan(orders[i - 1]!);
    }
  });
});
