/**
 * Workers-AI redelivery cost guard — lib/plaid/sync.ts
 * (buildAlreadyCategorizedPlaidIds / needsAiCategorization).
 *
 * Bug (fixed 2026-07-16): upsertTransactions ran the full categorization
 * pipeline, including the Workers-AI `categorizePlaidTransactions` call,
 * over EVERY incoming transaction — including rows Plaid redelivers in
 * `modified` (pending→posted, merchant refinement, amount finalization).
 * The upsert's `ON CONFLICT … category_id = COALESCE(transactions.category_id,
 * excluded.category_id)` never overwrites an already-set category, so the
 * AI result for a redelivered, already-categorized row was silently thrown
 * away — every redelivery re-paid for a model call whose output could
 * never land.
 *
 * These two functions are the pure, exported extraction of the skip
 * decision (see the block comment above them in lib/plaid/sync.ts) — kept
 * separate from upsertTransactions itself, which needs a full D1-backed
 * pipeline (accounts, categories, system-category detection, merchant
 * intelligence, rules) to exercise directly.
 */

import { buildAlreadyCategorizedPlaidIds, needsAiCategorization } from "@/lib/plaid/sync";

describe("buildAlreadyCategorizedPlaidIds", () => {
  it("includes an existing row's plaid_transaction_id when it has a category", () => {
    const set = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: "tx-categorized", category_id: "cat-1" },
    ]);
    expect(set.has("tx-categorized")).toBe(true);
  });

  it("excludes an existing row with category_id NULL", () => {
    const set = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: "tx-uncategorized", category_id: null },
    ]);
    expect(set.has("tx-uncategorized")).toBe(false);
  });

  it("skips rows with no plaid_transaction_id (manual entries) even if categorized", () => {
    const set = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: null, category_id: "cat-1" },
    ]);
    expect(set.size).toBe(0);
  });

  it("handles a mixed batch, keeping only the categorized ids", () => {
    const set = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: "tx-a", category_id: "cat-1" },
      { plaid_transaction_id: "tx-b", category_id: null },
      { plaid_transaction_id: "tx-c", category_id: "cat-2" },
    ]);
    expect(set).toEqual(new Set(["tx-a", "tx-c"]));
  });

  it("returns an empty set for no existing rows", () => {
    expect(buildAlreadyCategorizedPlaidIds([]).size).toBe(0);
  });
});

describe("needsAiCategorization", () => {
  it("returns false for a redelivered transaction whose existing row already has a category", () => {
    const alreadyCategorized = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: "tx-categorized", category_id: "cat-1" },
    ]);
    expect(needsAiCategorization("tx-categorized", alreadyCategorized)).toBe(false);
  });

  it("returns true for a redelivered transaction whose existing row is still uncategorized (COALESCE backfill target)", () => {
    const alreadyCategorized = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: "tx-uncategorized", category_id: null },
    ]);
    expect(needsAiCategorization("tx-uncategorized", alreadyCategorized)).toBe(true);
  });

  it("returns true for a brand-new transaction with no existing row at all", () => {
    const alreadyCategorized = buildAlreadyCategorizedPlaidIds([
      { plaid_transaction_id: "some-other-tx", category_id: "cat-1" },
    ]);
    expect(needsAiCategorization("tx-brand-new", alreadyCategorized)).toBe(true);
  });
});
