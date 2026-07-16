/**
 * computeReceiptSuggestions (lib/transactions/receipt-extract.ts) — the pure
 * math the receipt-intelligence UI trusts:
 *   1. Split rows sum EXACTLY to |amount| with tax/tip distributed pro-rata
 *   2. No split suggestion for: already-split rows, income, single-category
 *      receipts, or item totals wildly off the charge (wrong receipt)
 *   3. Category suggestion needs ≥80% dominance by a REAL category and must
 *      differ from the current category
 *   4. totalMatch tolerance is ±max($1, 2%)
 *   5. Unmatched model category names resolve to null (uncategorized group)
 */

import { computeReceiptSuggestions, setStoredItemCategory, type ReceiptExtraction } from "@/lib/transactions/receipt-extract";
import type { CategoryLite } from "@/lib/categories-cache";

const CATS: CategoryLite[] = [
  { id: "cat-groc", name: "Groceries", icon: "🛒", color: "#0E5A41", is_income: false },
  { id: "cat-house", name: "Household", icon: "🏠", color: "#1C8A64", is_income: false },
  { id: "cat-fun", name: "Fun Money", icon: "🎉", color: "#F2BD55", is_income: false },
];

function extraction(items: ReceiptExtraction["items"], totalCents: number | null = null): ReceiptExtraction {
  return { isReceipt: true, merchant: "COSTCO", date: "2026-07-12", totalCents, taxCents: null, items };
}

const UNSPLIT_EXPENSE = { amountCents: 10000, categoryId: null, hasSplits: false };

describe("computeReceiptSuggestions — split suggestion", () => {
  it("scales groups onto the full charge and sums exactly (tax distributed)", () => {
    // Items: 60 groceries + 30 household = 9000; charge 10000 (tax 1000).
    const s = computeReceiptSuggestions(
      extraction([
        { name: "MILK", amountCents: 6000, category: "Groceries" },
        { name: "PAPER TOWELS", amountCents: 3000, category: "Household" },
      ]),
      UNSPLIT_EXPENSE,
      CATS,
    );
    expect(s.suggestedSplit).not.toBeNull();
    const rows = s.suggestedSplit!;
    expect(rows.reduce((sum, r) => sum + r.amountCents, 0)).toBe(10000);
    const groc = rows.find((r) => r.categoryId === "cat-groc")!;
    const house = rows.find((r) => r.categoryId === "cat-house")!;
    // 6000/9000 and 3000/9000 of 10000, rounded, drift pinned to largest.
    expect(groc.amountCents).toBe(6667);
    expect(house.amountCents).toBe(3333);
  });

  it("no suggestion when the receipt clearly isn't this charge (>30% off)", () => {
    const s = computeReceiptSuggestions(
      extraction([
        { name: "A", amountCents: 1000, category: "Groceries" },
        { name: "B", amountCents: 1000, category: "Household" },
      ]),
      UNSPLIT_EXPENSE, // charge 10000 vs items 2000
      CATS,
    );
    expect(s.suggestedSplit).toBeNull();
  });

  it("no suggestion for single-category receipts, income, or already-split rows", () => {
    const oneCat = extraction([
      { name: "A", amountCents: 5000, category: "Groceries" },
      { name: "B", amountCents: 5000, category: "Groceries" },
    ]);
    expect(computeReceiptSuggestions(oneCat, UNSPLIT_EXPENSE, CATS).suggestedSplit).toBeNull();

    const twoCat = extraction([
      { name: "A", amountCents: 6000, category: "Groceries" },
      { name: "B", amountCents: 4000, category: "Household" },
    ]);
    expect(
      computeReceiptSuggestions(twoCat, { ...UNSPLIT_EXPENSE, amountCents: -10000 }, CATS).suggestedSplit,
    ).toBeNull(); // income
    expect(
      computeReceiptSuggestions(twoCat, { ...UNSPLIT_EXPENSE, hasSplits: true }, CATS).suggestedSplit,
    ).toBeNull(); // already split
  });

  it("unknown category names group as uncategorized (null) rows", () => {
    const s = computeReceiptSuggestions(
      extraction([
        { name: "A", amountCents: 6000, category: "Groceries" },
        { name: "B", amountCents: 4000, category: "Mystery Dept" },
      ]),
      UNSPLIT_EXPENSE,
      CATS,
    );
    expect(s.suggestedSplit).not.toBeNull();
    expect(s.suggestedSplit!.some((r) => r.categoryId === null)).toBe(true);
    expect(s.suggestedSplit!.reduce((sum, r) => sum + r.amountCents, 0)).toBe(10000);
  });
});

describe("computeReceiptSuggestions — category suggestion", () => {
  it("suggests the ≥80%-dominant category when it differs from the current one", () => {
    const s = computeReceiptSuggestions(
      extraction([
        { name: "A", amountCents: 8500, category: "Groceries" },
        { name: "B", amountCents: 1500, category: "Household" },
      ]),
      UNSPLIT_EXPENSE,
      CATS,
    );
    expect(s.suggestedCategory).toEqual({ id: "cat-groc", name: "Groceries" });
  });

  it("no suggestion when already that category or when dominance is by the null group", () => {
    const groc = extraction([{ name: "A", amountCents: 9000, category: "Groceries" }]);
    expect(
      computeReceiptSuggestions(groc, { ...UNSPLIT_EXPENSE, categoryId: "cat-groc" }, CATS).suggestedCategory,
    ).toBeNull();
    const unknown = extraction([{ name: "A", amountCents: 9000, category: "Nonsense" }]);
    expect(computeReceiptSuggestions(unknown, UNSPLIT_EXPENSE, CATS).suggestedCategory).toBeNull();
  });
});

describe("itemsSumPlausible — pairing-failure detection", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { itemsSumPlausible } = jest.requireActual("@/lib/transactions/receipt-extract") as typeof import("@/lib/transactions/receipt-extract");

  it("rejects the zero-heavy list (subtotal on item 1, rest $0 — 2026-07-15 trace)", () => {
    expect(itemsSumPlausible(extraction([
      { name: "Cascade", amountCents: 16052, category: "Groceries" },
      { name: "Milk", amountCents: 0, category: null },
      { name: "Bubbl'r", amountCents: 0, category: null },
      { name: "Fairlife", amountCents: 0, category: null },
      { name: "Fig Bar", amountCents: 0, category: null },
    ], 16970))).toBe(false);
  });

  it("rejects one item carrying >90% of a multi-item sum", () => {
    expect(itemsSumPlausible(extraction([
      { name: "A", amountCents: 15000, category: null },
      { name: "B", amountCents: 300, category: null },
      { name: "C", amountCents: 200, category: null },
    ], 16000))).toBe(false);
  });

  it("accepts a normal read and a single-item receipt", () => {
    expect(itemsSumPlausible(extraction([
      { name: "A", amountCents: 6000, category: null },
      { name: "B", amountCents: 4000, category: null },
    ], 10500))).toBe(true);
    expect(itemsSumPlausible(extraction([{ name: "Solo", amountCents: 9900, category: null }], 10500))).toBe(true);
  });

  it("rejects size-product inflation (items 3.3x the total)", () => {
    expect(itemsSumPlausible(extraction([
      { name: "A", amountCents: 20700, category: null },
      { name: "B", amountCents: 13100, category: null },
      { name: "C", amountCents: 8000, category: null },
      { name: "D", amountCents: 14900, category: null },
    ], 16970))).toBe(false);
  });
});

describe("pricedItemLineCount — PDF modality routing", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { pricedItemLineCount } = jest.requireActual("@/lib/transactions/receipt-extract") as typeof import("@/lib/transactions/receipt-extract");

  it("counts zero for the broken-font Costco layer (summary-only prices)", () => {
    const text = [
      "1 x Cascade Platinum Plus Dishwasher Detergent ActionPacs",
      "82 x 1.31 kg",
      "2 x Kirkland Signature Organic A2 Whole Milk",
      "Items Subtotal: $160.52",
      "Sales Tax: $3.13",
      "Tip: $16.05",
      "Executive Member credit: -$10.00",
      "Total: $169.70",
      "You saved: $10.00",
    ].join("\n");
    expect(pricedItemLineCount(text)).toBe(0);
  });

  it("counts priced item lines on a healthy digital receipt", () => {
    const text = [
      "1 x Cascade Platinum Plus Detergent $27.49",
      "2 x Kirkland Organic Milk $28.58",
      "1 x Bubbl'r Sparkling Water $10.99",
      "Items Subtotal: $160.52",
      "Total: $169.70",
    ].join("\n");
    expect(pricedItemLineCount(text)).toBe(3);
  });

  it("ignores bare-number lines with no item name", () => {
    expect(pricedItemLineCount("$27.49\n$3.13\nab $1.00")).toBe(0);
  });
});

describe("setStoredItemCategory — user chip corrections (2026-07-16)", () => {
  it("wire items carry the STORED index even when zero-amount noise is filtered out", () => {
    const s = computeReceiptSuggestions(
      extraction([
        { name: "A", amountCents: 6000, category: "Groceries" },
        { name: "NOISE", amountCents: 0, category: null }, // filtered from the wire
        { name: "B", amountCents: 4000, category: "Household" },
      ]),
      UNSPLIT_EXPENSE,
      CATS,
    );
    expect(s.items.map((it) => it.index)).toEqual([0, 2]);
  });

  it("writes the name at the stored index and the recompute picks it up", () => {
    const ex = extraction([
      { name: "A", amountCents: 8500, category: "Groceries" },
      { name: "B", amountCents: 1500, category: "Groceries" },
    ]);
    // All-Groceries → single-category, no split suggestion.
    expect(computeReceiptSuggestions(ex, UNSPLIT_EXPENSE, CATS).suggestedSplit).toBeNull();

    const corrected = setStoredItemCategory(ex, 1, "Household")!;
    expect(corrected.items[1]?.category).toBe("Household");
    expect(corrected.items[0]?.category).toBe("Groceries"); // untouched
    // The correction changes the read-time suggestion: now two groups → split.
    expect(computeReceiptSuggestions(corrected, UNSPLIT_EXPENSE, CATS).suggestedSplit).not.toBeNull();
  });

  it("null clears the tag; out-of-range or fractional index returns null", () => {
    const ex = extraction([{ name: "A", amountCents: 9000, category: "Groceries" }]);
    expect(setStoredItemCategory(ex, 0, null)!.items[0]?.category).toBeNull();
    expect(setStoredItemCategory(ex, 1, "Groceries")).toBeNull();
    expect(setStoredItemCategory(ex, -1, "Groceries")).toBeNull();
    expect(setStoredItemCategory(ex, 0.5, "Groceries")).toBeNull();
  });

  it("does not mutate the input extraction", () => {
    const ex = extraction([{ name: "A", amountCents: 9000, category: "Groceries" }]);
    setStoredItemCategory(ex, 0, "Household");
    expect(ex.items[0]?.category).toBe("Groceries");
  });
});

describe("computeReceiptSuggestions — total verify", () => {
  it("matches within max($1, 2%) and flags outside it; null with no total", () => {
    const items = [{ name: "A", amountCents: 10000, category: "Groceries" }];
    expect(computeReceiptSuggestions(extraction(items, 10150), UNSPLIT_EXPENSE, CATS).totalMatch).toBe(true);  // 1.5%
    expect(computeReceiptSuggestions(extraction(items, 12000), UNSPLIT_EXPENSE, CATS).totalMatch).toBe(false); // 20%
    expect(computeReceiptSuggestions(extraction(items, null), UNSPLIT_EXPENSE, CATS).totalMatch).toBeNull();
  });
});
