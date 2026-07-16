/**
 * Receipt line-item search (lib/transactions/receipt-item-search.ts) — the
 * pure match semantics behind "protein shake" finding the Costco charge.
 * Word-PREFIX matching mirrors the FTS path: "shake" matches "Shakes",
 * "shakes" does NOT match "Shake". Every token must match one item's name.
 */

import { receiptItemQueryTokens, findMatchingItemName } from "@/lib/transactions/receipt-item-search";
import type { ReceiptExtraction } from "@/lib/transactions/receipt-extract";

function extraction(names: string[]): ReceiptExtraction {
  return {
    isReceipt: true,
    merchant: "COSTCO",
    date: "2026-07-12",
    totalCents: 16970,
    taxCents: null,
    items: names.map((name) => ({ name, amountCents: 1000, category: null })),
  };
}

describe("receiptItemQueryTokens", () => {
  it("lowercases, strips punctuation, drops sub-2-char tokens", () => {
    expect(receiptItemQueryTokens("Protein Shake!")).toEqual(["protein", "shake"]);
    expect(receiptItemQueryTokens("a $5")).toEqual([]); // "a" too short, "$5" → "5" too short
    expect(receiptItemQueryTokens("  ")).toEqual([]);
  });
});

describe("findMatchingItemName", () => {
  const costco = extraction([
    "Cascade Platinum Plus Dishwasher Detergent ActionPacs, Fresh, 82-count",
    "Fairlife Nutrition Plan, 30g Protein Shake, Vanilla, 11.5 fl oz, 18-pack",
    "Island Way Sorbet Assortment, 12-pack",
  ]);

  it("matches when every token prefixes a word of one item's name", () => {
    expect(findMatchingItemName(costco, ["protein", "shake"])).toMatch(/Fairlife/);
    expect(findMatchingItemName(costco, ["sorbet"])).toMatch(/Island Way/);
    // Prefix: "deterg" matches "Detergent" (mirrors FTS "deterg"* behavior).
    expect(findMatchingItemName(costco, ["deterg"])).toMatch(/Cascade/);
  });

  it("requires ALL tokens on the SAME item; no cross-item mixing", () => {
    // "cascade" is on item 1, "sorbet" on item 3 — no single item has both.
    expect(findMatchingItemName(costco, ["cascade", "sorbet"])).toBeNull();
  });

  it("prefix direction mirrors FTS: 'shakes' does not match 'Shake'", () => {
    expect(findMatchingItemName(costco, ["shakes"])).toBeNull();
    expect(findMatchingItemName(costco, ["shake"])).toMatch(/Fairlife/);
  });

  it("never matches merchant/date/JSON fields — items only", () => {
    // "costco" appears in the extraction's merchant but no item name.
    expect(findMatchingItemName(costco, ["costco"])).toBeNull();
    expect(findMatchingItemName(costco, [])).toBeNull();
  });
});
