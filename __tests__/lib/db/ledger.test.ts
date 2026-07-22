/**
 * Tests for the ledger store resolver (lib/db/ledger.ts) — the seam that lets
 * the transactions store be sharded/migrated at scale by changing one file
 * instead of ~140 call sites.
 *
 * Today's guarantee: every user resolves to the single DB_LEDGER shard,
 * returned through retryingBinding() (transient-blip retry on single
 * statements; batch/withSession pass through raw).
 */

import {
  ledgerForUser,
  allLedgerShards,
  ledgerBucket,
  LEDGER_BUCKET_COUNT,
} from "@/lib/db/ledger";
import { retryingBinding } from "@/lib/db/session-db";

const env = {
  DB_LEDGER: { __id: "ledger" } as unknown as import("@cloudflare/workers-types").D1Database,
};

describe("ledgerForUser", () => {
  it("resolves every user to the single retry-wrapped DB_LEDGER shard today", () => {
    const wrapped = retryingBinding(env.DB_LEDGER);
    expect(ledgerForUser("user-a", env)).toBe(wrapped);
    expect(ledgerForUser("00000000-0000-0000-0000-000000000000", env)).toBe(wrapped);
    expect(ledgerForUser("", env)).toBe(wrapped);
  });
});

describe("allLedgerShards", () => {
  it("returns exactly the one physical ledger DB today, retry-wrapped", () => {
    expect(allLedgerShards(env)).toEqual([retryingBinding(env.DB_LEDGER)]);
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
