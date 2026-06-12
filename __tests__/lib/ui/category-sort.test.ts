import {
  sortCategoriesAlpha,
  partitionByRecent,
  recordRecentCategory,
  recordRecentPick,
} from "@/lib/ui/category-sort";

const cat = (id: string, name: string) => ({ id, name });

describe("sortCategoriesAlpha", () => {
  it("sorts alphabetically case-insensitively", () => {
    const input = [cat("3", "Rent"), cat("1", "groceries"), cat("2", "Bills")];
    const result = sortCategoriesAlpha(input);
    expect(result.map((c) => c.name)).toEqual(["Bills", "groceries", "Rent"]);
  });

  it("does not mutate the original array", () => {
    const input = [cat("b", "Zorro"), cat("a", "Alpha")];
    const original = [...input];
    sortCategoriesAlpha(input);
    expect(input).toEqual(original);
  });

  it("handles an empty array", () => {
    expect(sortCategoriesAlpha([])).toEqual([]);
  });

  it("handles a single item", () => {
    const single = [cat("1", "Utilities")];
    expect(sortCategoriesAlpha(single)).toEqual(single);
  });

  it("handles categories with identical names (stable order not required)", () => {
    const input = [cat("1", "Food"), cat("2", "Food")];
    const result = sortCategoriesAlpha(input);
    expect(result).toHaveLength(2);
    expect(result.every((c) => c.name === "Food")).toBe(true);
  });

  it("preserves extra properties on category objects", () => {
    const extended = [
      { id: "b", name: "Zorro", kind: "expense" },
      { id: "a", name: "Alpha", kind: "income" },
    ];
    const result = sortCategoriesAlpha(extended);
    expect(result[0]!.kind).toBe("income");
    expect(result[1]!.kind).toBe("expense");
  });
});

describe("partitionByRecent", () => {
  const categories = [
    cat("groceries", "Groceries"),
    cat("rent", "Rent"),
    cat("dining", "Dining"),
    cat("utilities", "Utilities"),
  ];

  it("puts recent ids first in MRU order", () => {
    const { recent } = partitionByRecent(categories, ["rent", "groceries"]);
    expect(recent.map((c) => c.id)).toEqual(["rent", "groceries"]);
  });

  it("rest is sorted alphabetically", () => {
    const { rest } = partitionByRecent(categories, ["rent"]);
    expect(rest.map((c) => c.name)).toEqual(["Dining", "Groceries", "Utilities"]);
  });

  it("recent items are excluded from rest", () => {
    const { recent, rest } = partitionByRecent(categories, ["rent", "groceries"]);
    const recentIds = new Set(recent.map((c) => c.id));
    for (const r of rest) {
      expect(recentIds.has(r.id)).toBe(false);
    }
  });

  it("returns all items in rest when no recent ids", () => {
    const { recent, rest } = partitionByRecent(categories, []);
    expect(recent).toHaveLength(0);
    expect(rest).toHaveLength(categories.length);
  });

  it("silently drops recent ids that don't match any category", () => {
    const { recent, rest } = partitionByRecent(categories, ["nonexistent", "rent"]);
    expect(recent.map((c) => c.id)).toEqual(["rent"]);
    expect(rest).toHaveLength(3);
  });

  it("handles empty category list", () => {
    const { recent, rest } = partitionByRecent([], ["rent"]);
    expect(recent).toHaveLength(0);
    expect(rest).toHaveLength(0);
  });
});

describe("recordRecentCategory", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("does nothing when id is empty string", () => {
    recordRecentCategory("");
    expect(localStorage.getItem("mic:recent-categories")).toBeNull();
  });

  it("writes the category id to localStorage", () => {
    recordRecentCategory("groceries");
    const stored = JSON.parse(localStorage.getItem("mic:recent-categories")!);
    expect(stored).toContain("groceries");
  });

  it("prepends new ids (MRU order)", () => {
    recordRecentCategory("rent");
    recordRecentCategory("groceries");
    const stored = JSON.parse(localStorage.getItem("mic:recent-categories")!);
    expect(stored[0]).toBe("groceries");
    expect(stored[1]).toBe("rent");
  });

  it("deduplicates: re-picking an existing id moves it to front", () => {
    recordRecentCategory("rent");
    recordRecentCategory("groceries");
    recordRecentCategory("rent");
    const stored = JSON.parse(localStorage.getItem("mic:recent-categories")!);
    expect(stored[0]).toBe("rent");
    expect(stored.filter((x: string) => x === "rent")).toHaveLength(1);
  });

  it("keeps at most 3 recent ids", () => {
    recordRecentCategory("a");
    recordRecentCategory("b");
    recordRecentCategory("c");
    recordRecentCategory("d");
    const stored = JSON.parse(localStorage.getItem("mic:recent-categories")!);
    expect(stored).toHaveLength(3);
    expect(stored[0]).toBe("d");
    expect(stored).not.toContain("a");
  });
});

describe("recordRecentPick (per-kind stores)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("each kind has its own storage key and list", () => {
    recordRecentPick("envelopes", "env-1");
    recordRecentPick("zero-based-categories", "zb-1");
    recordRecentPick("custom-buckets", "cb-1");
    expect(JSON.parse(localStorage.getItem("mic:recent-envelopes")!)).toEqual(["env-1"]);
    expect(JSON.parse(localStorage.getItem("mic:recent-zero-based-categories")!)).toEqual(["zb-1"]);
    expect(JSON.parse(localStorage.getItem("mic:recent-custom-buckets")!)).toEqual(["cb-1"]);
    expect(localStorage.getItem("mic:recent-categories")).toBeNull();
  });

  it("the categories kind keeps the grandfathered key recordRecentCategory uses", () => {
    recordRecentPick("categories", "groceries");
    expect(JSON.parse(localStorage.getItem("mic:recent-categories")!)).toEqual(["groceries"]);
  });
});
