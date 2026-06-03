/**
 * Tests for the ledger store resolver (lib/db/ledger.ts) — the seam that lets
 * the transactions store be sharded/migrated at scale by changing one file
 * instead of ~140 call sites.
 *
 * Today's guarantee: behavior is identical to a direct env.DB_LEDGER access
 * (single shard → every user resolves to DB_LEDGER).
 */

import {
  ledgerForUser,
  allLedgerShards,
  ledgerBucket,
  LEDGER_BUCKET_COUNT,
} from "@/lib/db/ledger";

const env = {
  DB_LEDGER: { __id: "ledger" } as unknown as import("@cloudflare/workers-types").D1Database,
};

describe("ledgerForUser", () => {
  it("returns the single DB_LEDGER shard for any user today", () => {
    expect(ledgerForUser("user-a", env)).toBe(env.DB_LEDGER);
    expect(ledgerForUser("00000000-0000-0000-0000-000000000000", env)).toBe(env.DB_LEDGER);
    expect(ledgerForUser("", env)).toBe(env.DB_LEDGER);
  });
});

describe("allLedgerShards", () => {
  it("returns exactly the one physical ledger DB today", () => {
    expect(allLedgerShards(env)).toEqual([env.DB_LEDGER]);
  });
});

describe("ledgerBucket", () => {
  it("is deterministic and stable for a given id", () => {
    expect(ledgerBucket("user-a")).toBe(ledgerBucket("user-a"));
  });

  it("always lands in [0, LEDGER_BUCKET_COUNT)", () => {
    for (const id of ["a", "user-1", crypto.randomUUID(), crypto.randomUUID(), "💸"]) {
      const b = ledgerBucket(id);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(LEDGER_BUCKET_COUNT);
      expect(Number.isInteger(b)).toBe(true);
    }
  });

  it("spreads ids across many buckets (not a constant)", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) seen.add(ledgerBucket(`user-${i}`));
    // A healthy hash over 2000 ids should touch a large share of 256 buckets.
    expect(seen.size).toBeGreaterThan(200);
  });
});
