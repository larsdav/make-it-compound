/**
 * Tests for the transfer-pairing heuristic matcher.
 *
 * matchPairs is the pure algorithmic core — no env mock required.
 * It receives a list of candidate transactions and returns probable
 * pair suggestions per the rules in lib/transfers/pairing.ts.
 */

import { matchPairs } from "@/lib/transfers/pairing";

function tx(
  id: string,
  account: string,
  amount: number,
  date: string,
  name = "Transfer",
): {
  id: string;
  account_id: string;
  amount_cents: number;
  date: string;
  name: string;
  merchant_name: string | null;
} {
  return {
    id,
    account_id:    account,
    amount_cents:  amount,
    date,
    name,
    merchant_name: null,
  };
}

describe("matchPairs", () => {
  it("pairs an obvious same-day account-to-account transfer at high-ish confidence", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20", "TRANSFER TO SAVINGS"),
      tx("b", "savings",  -50000, "2026-05-20", "TRANSFER FROM CHECKING"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      outflowTxnId: "a",
      inflowTxnId:  "b",
      amountCents:  50000,
      confidence:   "medium",   // same-day OR transferish wording → medium
    });
  });

  it("does NOT pair two txns on the same account (same account is never an external transfer)", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "checking", -50000, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("does NOT pair when amounts differ even by one cent", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -49999, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("requires opposite signs — two outflows are not a transfer", () => {
    const candidates = [
      tx("a", "checking", 50000, "2026-05-20"),
      tx("b", "savings",  50000, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("respects the ±3-day window — 4 days apart is NOT a pair", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -50000, "2026-05-24"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("accepts a 3-day delay with low confidence (no transferish wording, different day)", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20", "ACH OUT"),
      tx("b", "savings",  -50000, "2026-05-23", "ACH IN"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);
    expect(out[0]!.confidence).toBe("low");
  });

  it("picks the closest-dated match when multiple opposite legs are in the bucket", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -50000, "2026-05-23"),   // 3 days off
      tx("c", "savings",  -50000, "2026-05-21"),   // 1 day off — should win
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);
    expect(out[0]!.inflowTxnId).toBe("c");
  });

  it("does NOT double-claim a leg already paired in this pass", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20"),
      tx("b", "savings",  -50000, "2026-05-20"),
      tx("c", "money_mkt", -50000, "2026-05-20"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out).toHaveLength(1);   // only one pair, not two — b can't be reused
  });

  it("ignores zero-amount entries (shouldn't match anything)", () => {
    const candidates = [
      tx("a", "checking", 0, "2026-05-20"),
      tx("b", "savings",  0, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 50)).toEqual([]);
  });

  it("bumps confidence to medium when transferish wording appears on either leg", () => {
    const candidates = [
      tx("a", "checking", 50000,  "2026-05-20", "Random outgoing"),
      tx("b", "savings",  -50000, "2026-05-22", "XFER FROM CHECKING"),
    ];
    const out = matchPairs(candidates, 50);
    expect(out[0]!.confidence).toBe("medium");
  });

  it("respects the limit parameter", () => {
    const candidates = [
      tx("a1", "checking", 100, "2026-05-20"),
      tx("b1", "savings",  -100, "2026-05-20"),
      tx("a2", "checking", 200, "2026-05-20"),
      tx("b2", "savings",  -200, "2026-05-20"),
      tx("a3", "checking", 300, "2026-05-20"),
      tx("b3", "savings",  -300, "2026-05-20"),
    ];
    expect(matchPairs(candidates, 2)).toHaveLength(2);
  });
});
