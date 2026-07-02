/**
 * lib/bulk-suggestion — the transactions-list bulk-categorize banner math:
 * >=3 uncategorized hits for one merchant, best-count wins, and persisted
 * dismissals exclude a merchant so the NEXT-best candidate surfaces.
 */

import { describe, expect, it } from "vitest";
import type { TransactionsResponse } from "@compound/shared";

import { findBulkSuggestion } from "../../lib/bulk-suggestion";

let seq = 0;
function txn(merchant: string | null, name: string, categoryId: string | null = null) {
  return {
    id: `t${++seq}`,
    merchantName: merchant,
    name,
    categoryId,
  } as TransactionsResponse["transactions"][number];
}

function page(...transactions: ReturnType<typeof txn>[]): TransactionsResponse {
  return { transactions } as TransactionsResponse;
}

describe("findBulkSuggestion", () => {
  it("suggests the merchant with the most uncategorized transactions (>=3)", () => {
    const s = findBulkSuggestion([
      page(
        txn("Starbucks", "STARBUCKS 123"),
        txn("Starbucks", "STARBUCKS 456"),
        txn("Starbucks", "STARBUCKS 789"),
        txn("Shell", "SHELL OIL"),
        txn("Shell", "SHELL OIL"),
      ),
    ]);
    expect(s?.merchant).toBe("Starbucks");
    expect(s?.ids).toHaveLength(3);
  });

  it("returns null below the 3-hit threshold or when all are categorized", () => {
    expect(findBulkSuggestion([page(txn("Shell", "SHELL"), txn("Shell", "SHELL"))])).toBeNull();
    expect(
      findBulkSuggestion([
        page(txn("Shell", "SHELL", "cat1"), txn("Shell", "SHELL", "cat1"), txn("Shell", "SHELL", "cat1")),
      ]),
    ).toBeNull();
    expect(findBulkSuggestion([])).toBeNull();
  });

  it("counts across pages and falls back to the raw name when merchant is null", () => {
    const s = findBulkSuggestion([
      page(txn(null, "VENMO PAYMENT"), txn(null, "VENMO PAYMENT")),
      page(txn(null, "VENMO PAYMENT")),
    ]);
    expect(s?.merchant).toBe("VENMO PAYMENT");
    expect(s?.ids).toHaveLength(3);
  });

  it("a dismissed merchant is skipped and the NEXT-best candidate surfaces", () => {
    const pages = [
      page(
        txn("Starbucks", "SB"), txn("Starbucks", "SB"), txn("Starbucks", "SB"), txn("Starbucks", "SB"),
        txn("Shell", "SHELL"), txn("Shell", "SHELL"), txn("Shell", "SHELL"),
      ),
    ];
    expect(findBulkSuggestion(pages)?.merchant).toBe("Starbucks");
    expect(findBulkSuggestion(pages, new Set(["Starbucks"]))?.merchant).toBe("Shell");
    expect(findBulkSuggestion(pages, new Set(["Starbucks", "Shell"]))).toBeNull();
  });
});
