/**
 * Re-link-dedup / pending-promotion decision — lib/plaid/sync.ts
 * (resolveTransactionDedup). Pure function, no D1 needed — see the block
 * comment above it in sync.ts for the full precedence rationale.
 *
 * The pending_transaction_id path (2026-07-21) is the main addition under
 * test here: it must fire ahead of the tuple heuristic, must not be windowed
 * by date, and must promote even when amount/merchant drifted between the
 * pending and posted versions — exactly the case the tuple match would miss.
 */

import { resolveTransactionDedup } from "@/lib/plaid/sync";

function baseTx(overrides: Partial<Parameters<typeof resolveTransactionDedup>[0]> = {}) {
  return {
    transaction_id: "new-id",
    date: "2026-07-20",
    amount: 45.0,
    merchant_name: "Some Restaurant" as string | null,
    name: "SOME RESTAURANT",
    pending_transaction_id: null as string | null,
    ...overrides,
  };
}

const EMPTY_KEYS = new Set<string>();
const EMPTY_PLAID_IDS = new Set<string>();
const EMPTY_PENDING_REFS = new Map<string, { id: string; pending: number }>();
const EMPTY_SIBLINGS = new Set<string>();
const EMPTY_TUPLE = new Map<string, { id: string; plaid_transaction_id: string | null; pending: number }>();

describe("resolveTransactionDedup", () => {
  it("inserts when nothing matches at all", () => {
    const decision = resolveTransactionDedup(
      baseTx(), EMPTY_KEYS, EMPTY_PLAID_IDS, EMPTY_PENDING_REFS, EMPTY_SIBLINGS, EMPTY_TUPLE,
    );
    expect(decision).toEqual({ action: "insert" });
  });

  it("inserts on an exact (date|amount|merchant|plaid_transaction_id) match — upsert path", () => {
    const t = baseTx();
    const keys = new Set([`${t.date}|4500|some restaurant|${t.transaction_id}`]);
    const decision = resolveTransactionDedup(t, keys, EMPTY_PLAID_IDS, EMPTY_PENDING_REFS, EMPTY_SIBLINGS, EMPTY_TUPLE);
    expect(decision).toEqual({ action: "insert" });
  });

  it("inserts when this transaction_id is already persisted (tuple drifted)", () => {
    const t = baseTx();
    const ids = new Set([t.transaction_id]);
    const decision = resolveTransactionDedup(t, EMPTY_KEYS, ids, EMPTY_PENDING_REFS, EMPTY_SIBLINGS, EMPTY_TUPLE);
    expect(decision).toEqual({ action: "insert" });
  });

  describe("pending_transaction_id — the authoritative promotion signal", () => {
    it("promotes when the referenced row is still pending", () => {
      const t = baseTx({ pending_transaction_id: "old-pending-id" });
      const refs = new Map([["old-pending-id", { id: "existing-row-1", pending: 1 }]]);
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, refs, EMPTY_SIBLINGS, EMPTY_TUPLE);
      expect(decision).toEqual({ action: "promote", existingId: "existing-row-1" });
    });

    it("promotes even when amount and merchant have drifted from the pending version (tuple would miss this)", () => {
      // The posted amount ($52) differs from whatever the pending row was
      // stored at — a tuple lookup keyed on today's amount would never find
      // it, but the direct id reference still resolves it correctly.
      const t = baseTx({ amount: 52.0, merchant_name: "Some Restaurant (Final)", pending_transaction_id: "old-pending-id" });
      const refs = new Map([["old-pending-id", { id: "existing-row-1", pending: 1 }]]);
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, refs, EMPTY_SIBLINGS, EMPTY_TUPLE);
      expect(decision).toEqual({ action: "promote", existingId: "existing-row-1" });
    });

    it("does NOT promote when the referenced row is no longer pending (already posted/settled)", () => {
      const t = baseTx({ pending_transaction_id: "old-pending-id" });
      const refs = new Map([["old-pending-id", { id: "existing-row-1", pending: 0 }]]);
      // Falls through to the tuple path; no tuple match either → insert.
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, refs, EMPTY_SIBLINGS, EMPTY_TUPLE);
      expect(decision).toEqual({ action: "insert" });
    });

    it("falls through to the tuple path when pending_transaction_id doesn't resolve to any known row", () => {
      const t = baseTx({ pending_transaction_id: "unknown-id" });
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, EMPTY_PENDING_REFS, EMPTY_SIBLINGS, EMPTY_TUPLE);
      expect(decision).toEqual({ action: "insert" });
    });

    it("takes precedence over a household-sibling tuple match", () => {
      const t = baseTx({ pending_transaction_id: "old-pending-id" });
      const refs = new Map([["old-pending-id", { id: "existing-row-1", pending: 1 }]]);
      const siblings = new Set([`${t.date}|4500|some restaurant`]);
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, refs, siblings, EMPTY_TUPLE);
      expect(decision).toEqual({ action: "promote", existingId: "existing-row-1" });
    });
  });

  describe("household sibling dedup", () => {
    it("skips when a household sibling already holds this exact tuple", () => {
      const t = baseTx();
      const siblings = new Set([`${t.date}|4500|some restaurant`]);
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, EMPTY_PENDING_REFS, siblings, EMPTY_TUPLE);
      expect(decision).toEqual({ action: "skip" });
    });
  });

  describe("tuple fallback (own existing rows)", () => {
    it("promotes when the tuple matches an existing PENDING row", () => {
      const t = baseTx();
      const tuple = new Map([
        [`${t.date}|4500|some restaurant`, { id: "existing-row-2", plaid_transaction_id: "old-id", pending: 1 }],
      ]);
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, EMPTY_PENDING_REFS, EMPTY_SIBLINGS, tuple);
      expect(decision).toEqual({ action: "promote", existingId: "existing-row-2" });
    });

    it("skips a true re-link duplicate — tuple matches a non-pending existing row", () => {
      const t = baseTx();
      const tuple = new Map([
        [`${t.date}|4500|some restaurant`, { id: "existing-row-2", plaid_transaction_id: "old-id", pending: 0 }],
      ]);
      const decision = resolveTransactionDedup(t, EMPTY_KEYS, EMPTY_PLAID_IDS, EMPTY_PENDING_REFS, EMPTY_SIBLINGS, tuple);
      expect(decision).toEqual({ action: "skip" });
    });
  });
});
