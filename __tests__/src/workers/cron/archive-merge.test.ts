/**
 * Transaction archive merge (data-loss fix, LIFE). archiveOneUserMonth writes
 * to a DETERMINISTIC R2 key, so it must read-modify-write, never blind
 * overwrite: a backdated transaction inserted into an already-archived-and-
 * deleted month, or a partial (non-transactional) delete re-run, would
 * otherwise clobber every previously-archived row for that month (and shrink
 * the "kept forever" transaction_monthly_summary to just the new rows). These
 * cover the two pure helpers the fix is built on.
 */

import { mergeArchivedTxns, summarizeByCategory } from "@/src/workers/cron/daily";
import type { RawTxn } from "@/src/workers/cron/daily";

function txn(over: Partial<RawTxn> & { id: string }): RawTxn {
  return {
    id: over.id,
    user_id: over.user_id ?? "u1",
    account_id: over.account_id ?? "a1",
    category_id: over.category_id ?? null,
    date: over.date ?? "2024-01-15",
    amount_cents: over.amount_cents ?? 100,
    merchant_name: over.merchant_name ?? null,
    name: over.name ?? "txn",
    pending: over.pending ?? 0,
    notes: over.notes ?? null,
    plaid_transaction_id: over.plaid_transaction_id ?? null,
    is_manual: over.is_manual ?? 0,
    created_at: over.created_at ?? "2024-01-15T00:00:00Z",
  };
}

describe("mergeArchivedTxns", () => {
  it("preserves rows that exist only in the prior archive (the clobber fix)", () => {
    // Month was fully archived (3 rows) then a single backdated txn landed and
    // is the ONLY live D1 row this run — the merge must keep all 4, not just
    // the new one.
    const existing = [txn({ id: "old1" }), txn({ id: "old2" }), txn({ id: "old3" })];
    const current = [txn({ id: "new1", date: "2024-01-20" })];
    const merged = mergeArchivedTxns(existing, current);
    expect(merged.map((r) => r.id).sort()).toEqual(["new1", "old1", "old2", "old3"]);
  });

  it("dedups by id with the live D1 row winning (partial-delete re-run)", () => {
    const existing = [txn({ id: "x", amount_cents: 100, category_id: "catA" })];
    const current = [txn({ id: "x", amount_cents: 250, category_id: "catB" })];
    const merged = mergeArchivedTxns(existing, current);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.amount_cents).toBe(250);
    expect(merged[0]!.category_id).toBe("catB");
  });

  it("first archive (no existing object) returns exactly the live rows", () => {
    const current = [txn({ id: "a" }), txn({ id: "b" })];
    const merged = mergeArchivedTxns([], current);
    expect(merged.map((r) => r.id).sort()).toEqual(["a", "b"]);
  });

  it("orders output date-descending for deterministic bytes", () => {
    const merged = mergeArchivedTxns(
      [txn({ id: "a", date: "2024-01-01" })],
      [txn({ id: "b", date: "2024-01-31" })],
    );
    expect(merged.map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("summarizeByCategory", () => {
  it("recomputes totals from the full merged set, not just the new row", () => {
    // Regression: the permanent aggregate must reflect the whole month, so a
    // backdated-only re-run can't shrink the summary to one row.
    const merged = mergeArchivedTxns(
      [txn({ id: "old", category_id: "groceries", amount_cents: 5000 })],
      [txn({ id: "new", category_id: "groceries", amount_cents: 1000 })],
    );
    const g = summarizeByCategory(merged).get("groceries")!;
    expect(g.txn_count).toBe(2);
    expect(g.total_cents).toBe(6000);
    expect(g.spend_cents).toBe(6000);
    expect(g.income_cents).toBe(0);
  });

  it("splits spend vs income by sign and keys null category under __uncat__", () => {
    const buckets = summarizeByCategory([
      txn({ id: "spend", category_id: "cat", amount_cents: 300 }),
      txn({ id: "income", category_id: "cat", amount_cents: -1200 }),
      txn({ id: "uncat", category_id: null, amount_cents: 400 }),
    ]);
    const cat = buckets.get("cat")!;
    expect(cat.txn_count).toBe(2);
    expect(cat.total_cents).toBe(300 - 1200);
    expect(cat.spend_cents).toBe(300);
    expect(cat.income_cents).toBe(1200);
    expect(buckets.get("__uncat__")!.spend_cents).toBe(400);
  });
});
