/**
 * Household-aware spend MERGE helpers (the 2026-06-28 household-aware budget
 * methods change). Each `merge*` helper folds the per-user spend maps returned
 * by `compute*SpendForUsers(scope.userIds)` into one household total: amounts
 * summed by bucket/category id, transaction/unmapped lists concatenated and
 * re-sorted newest-first, mapping sources unioned, counts summed.
 *
 * Pure functions — no D1/env. These pin the contract every household-aware
 * summary route + coach rollup relies on.
 */

import { mergeZeroBasedSpend } from "@/lib/budget-methods/zero-based/setup";
import { mergeFiftyThirtyTwentySpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { mergeCustomMonthSpend } from "@/lib/budget-methods/custom/setup";
import { mergeEnvelopeSpend } from "@/lib/budget-methods/envelope/setup";
import { mergePayYourselfFirstActivity } from "@/lib/budget-methods/pay-yourself-first/setup";

describe("mergeZeroBasedSpend", () => {
  it("sums spend per category across members and unions sources", () => {
    const owner = {
      spentByCategory: new Map([["cat-a", 1000], ["cat-b", 500]]),
      unmapped: [{ id: "o1", merchant: "M", amountCents: 200, date: "2026-06-10" }],
      sourceByTxn: new Map([["t-owner", "manual" as const]]),
    };
    const partner = {
      spentByCategory: new Map([["cat-a", 250], ["cat-c", 900]]),
      unmapped: [{ id: "p1", merchant: "N", amountCents: 300, date: "2026-06-20" }],
      sourceByTxn: new Map([["t-partner", "ai" as const]]),
    };
    const merged = mergeZeroBasedSpend([owner, partner]);
    // cat-a is owned by the owner's bucket and both spouses map into it.
    expect(merged.spentByCategory.get("cat-a")).toBe(1250);
    expect(merged.spentByCategory.get("cat-b")).toBe(500);
    expect(merged.spentByCategory.get("cat-c")).toBe(900);
    // unmapped concatenated, newest first.
    expect(merged.unmapped.map((u) => u.id)).toEqual(["p1", "o1"]);
    expect(merged.sourceByTxn.get("t-owner")).toBe("manual");
    expect(merged.sourceByTxn.get("t-partner")).toBe("ai");
  });

  it("returns an empty result for an empty member list", () => {
    const merged = mergeZeroBasedSpend([]);
    expect(merged.spentByCategory.size).toBe(0);
    expect(merged.unmapped).toEqual([]);
  });

  it("is byte-identical to the single member for a solo household", () => {
    const solo = {
      spentByCategory: new Map([["cat-a", 1000]]),
      unmapped: [],
      sourceByTxn: new Map([["t1", "rule" as const]]),
    };
    const merged = mergeZeroBasedSpend([solo]);
    expect([...merged.spentByCategory]).toEqual([["cat-a", 1000]]);
    expect(merged.sourceByTxn.get("t1")).toBe("rule");
  });
});

describe("mergeFiftyThirtyTwentySpend", () => {
  it("sums each bucket and merges transaction lists newest-first", () => {
    const owner = {
      spentByBucket: { needs: 1000, wants: 500, savings: 0 },
      transactions: [{ id: "o1", merchant: "M", amountCents: 1000, date: "2026-06-05", bucket: "needs" as const, source: "manual" as const }],
      unmapped: [],
    };
    const partner = {
      spentByBucket: { needs: 200, wants: 0, savings: 700 },
      transactions: [{ id: "p1", merchant: "N", amountCents: 700, date: "2026-06-25", bucket: "savings" as const, source: "ai" as const }],
      unmapped: [{ id: "p2", merchant: "U", amountCents: 50, date: "2026-06-15", bucket: null, source: null }],
    };
    const merged = mergeFiftyThirtyTwentySpend([owner, partner]);
    expect(merged.spentByBucket).toEqual({ needs: 1200, wants: 500, savings: 700 });
    expect(merged.transactions.map((t) => t.id)).toEqual(["p1", "o1"]); // newest first
    expect(merged.unmapped.map((u) => u.id)).toEqual(["p2"]);
  });
});

describe("mergeCustomMonthSpend", () => {
  it("sums spend AND counts per bucket id across members", () => {
    const owner = {
      spentByBucket: new Map([["b1", 1000]]),
      countByBucket: new Map([["b1", 2]]),
      transactions: [{ id: "o1", merchant: "M", amountCents: 1000, date: "2026-06-01", bucketId: "b1", source: "manual" as const }],
      unmapped: [],
    };
    const partner = {
      spentByBucket: new Map([["b1", 400], ["b2", 600]]),
      countByBucket: new Map([["b1", 1], ["b2", 3]]),
      transactions: [{ id: "p1", merchant: "N", amountCents: 600, date: "2026-06-02", bucketId: "b2", source: "ai" as const }],
      unmapped: [],
    };
    const merged = mergeCustomMonthSpend([owner, partner]);
    expect(merged.spentByBucket.get("b1")).toBe(1400);
    expect(merged.countByBucket.get("b1")).toBe(3);
    expect(merged.countByBucket.get("b2")).toBe(3);
    expect(merged.transactions.map((t) => t.id)).toEqual(["p1", "o1"]); // newest first
  });
});

describe("mergeEnvelopeSpend", () => {
  it("sums net spend per envelope id and unions sources", () => {
    const owner = {
      spentByEnvelope: new Map([["e1", 1000]]),
      unmapped: [{ id: "o1", merchant: "M", amountCents: 100, date: "2026-06-01" }],
      sourceByTxn: new Map([["t-o", "manual" as const]]),
    };
    const partner = {
      spentByEnvelope: new Map([["e1", -200], ["e2", 800]]), // refund nets in
      unmapped: [],
      sourceByTxn: new Map([["t-p", "ai" as const]]),
    };
    const merged = mergeEnvelopeSpend([owner, partner]);
    expect(merged.spentByEnvelope.get("e1")).toBe(800);
    expect(merged.spentByEnvelope.get("e2")).toBe(800);
    expect(merged.sourceByTxn.get("t-o")).toBe("manual");
    expect(merged.sourceByTxn.get("t-p")).toBe("ai");
  });
});

describe("mergePayYourselfFirstActivity", () => {
  it("sums spend + flag counts and merges transactions newest-first", () => {
    const owner = {
      spentCents: 1000,
      transactions: [{ id: "o1", merchant: "M", amountCents: 1000, date: "2026-06-03", flagged: false }],
      flaggedCount: 1,
    };
    const partner = {
      spentCents: 2500,
      transactions: [{ id: "p1", merchant: "N", amountCents: 2500, date: "2026-06-09", flagged: true }],
      flaggedCount: 2,
    };
    const merged = mergePayYourselfFirstActivity([owner, partner]);
    expect(merged.spentCents).toBe(3500);
    expect(merged.flaggedCount).toBe(3);
    expect(merged.transactions.map((t) => t.id)).toEqual(["p1", "o1"]); // newest first
  });
});
