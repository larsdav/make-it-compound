/**
 * Month-bounded mapping reads (performance fix) across the four
 * compute*SpendForUsers helpers:
 *   lib/budget-methods/envelope/setup.ts               computeEnvelopeSpendForUsers
 *   lib/budget-methods/zero-based/setup.ts              computeZeroBasedSpendForUsers
 *   lib/budget-methods/fifty-thirty-twenty/setup.ts     computeFiftyThirtyTwentySpendForUsers
 *   lib/budget-methods/custom/setup.ts                  computeCustomSpendForUsers
 *
 * Each mapping table (envelope_transaction_mappings, zero_based_transaction_
 * mappings, fifty_thirty_twenty_mappings, custom_method_mappings) carries no
 * date column, so before this fix the mapping read was `WHERE user_id IN
 * (...)` with NO bound on which transactions — a user's ENTIRE lifetime
 * mapping history was fetched on every dashboard/roster view even though only
 * ids present in the month's own transactions are ever consumed. The fix
 * sequences the fetches (transactions first) and bounds the mapping query
 * with `AND transaction_id IN (...)` over that month's transaction ids.
 *
 * These tests plant an OUT-OF-WINDOW mapping row (for a transaction dated
 * before the target month, so the ledger query never returns it) alongside
 * an IN-WINDOW one, and assert:
 *   1. The mapping SQL is actually bounded (`transaction_id IN`) — a
 *      regression guard against reverting to the bare `user_id IN` shape.
 *   2. The out-of-window mapping never contributes to the output — bit-
 *      identical to the old unbounded-then-discard behavior, because an
 *      out-of-window mapping was always irrelevant (its transaction never
 *      appears in the month's spend either way).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { computeEnvelopeSpendForUsers } from "@/lib/budget-methods/envelope/setup";
import { computeZeroBasedSpendForUsers } from "@/lib/budget-methods/zero-based/setup";
import { computeFiftyThirtyTwentySpendForUsers } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { computeCustomSpendForUsers } from "@/lib/budget-methods/custom/setup";

jest.mock("@/lib/categories/system", () => ({
  ...jest.requireActual("@/lib/categories/system"),
  // Exclusion resolution is orthogonal to the month-bounding fix under test —
  // stub it to an empty set so every fetched transaction counts as spend.
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
}));

const USER = "00000000-0000-0000-0000-000000000001";
const MONTH_START = "2026-07-01";

const IN_WINDOW_TXN = { id: "txn-in-window", user_id: USER, merchant: "Coffee Shop", amount_cents: 500, date: "2026-07-05" };
// Never returned by the ledger query (dated before MONTH_START) — its mapping
// row must never surface once the mapping read is bounded to this month's ids.
const OUT_OF_WINDOW_TXN_ID = "txn-out-of-window";

/** A minimal fake DB: the ledger query returns only in-window transactions
 *  (mirroring what a real `date >= monthStart` filter would already do — the
 *  fix under test is the MAPPING read, not this one); the mapping query
 *  inspects its own SQL text + bound args like a real engine would. */
function fakeDb(opts: {
  mappingSqlMarker: string; // e.g. "FROM envelope_transaction_mappings"
  mappingRows: Array<Record<string, unknown>>; // full lifetime table contents
  mappingRowTxnIdKey: string; // e.g. "transaction_id"
}) {
  const queries: string[] = [];
  const ledger = {
    prepare(sql: string) {
      queries.push(sql);
      return {
        bind: (..._args: unknown[]) => ({
          all: async () => ({ results: sql.includes("FROM transactions") ? [IN_WINDOW_TXN] : [] }),
        }),
      };
    },
  };
  const core = {
    prepare(sql: string) {
      return {
        bind: (...args: unknown[]) => ({
          all: async () => {
            queries.push(sql);
            if (sql.includes(opts.mappingSqlMarker)) {
              // Args are always [...userIds, ...chunkedTxnIds] per the fix —
              // the trailing entries (beyond the single USER bind here) are
              // the transaction-id bound list.
              const boundTxnIds = args.slice(1) as string[];
              const bounded = sql.includes("transaction_id IN");
              const rows = bounded
                ? opts.mappingRows.filter((r) => boundTxnIds.includes(r[opts.mappingRowTxnIdKey] as string))
                : opts.mappingRows; // unbounded shape — would leak lifetime history
              return { results: rows };
            }
            return { results: [] };
          },
        }),
      };
    },
  };
  const env = { DB_CORE: core, DB_LEDGER: ledger } as unknown as CompoundEnv;
  // Route ledgerForUser(...) through the same fake — jest.mock below wires it.
  return { env, queries };
}

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: (_userId: string, env: CompoundEnv) => (env as unknown as { DB_LEDGER: unknown }).DB_LEDGER,
}));

describe("computeEnvelopeSpendForUsers — month-bounded mapping read", () => {
  it("bounds the mapping query to the month's transaction ids and ignores an out-of-window mapping", async () => {
    const { env, queries } = fakeDb({
      mappingSqlMarker: "FROM envelope_transaction_mappings",
      mappingRowTxnIdKey: "transaction_id",
      mappingRows: [
        { user_id: USER, transaction_id: IN_WINDOW_TXN.id, envelope_id: "env-1", source: "manual" },
        { user_id: USER, transaction_id: OUT_OF_WINDOW_TXN_ID, envelope_id: "env-2", source: "manual" },
      ],
    });

    const out = await computeEnvelopeSpendForUsers([USER], env, MONTH_START);
    const spend = out.get(USER)!;

    // Only the in-window transaction's mapping counted — 500 cents into env-1.
    expect(spend.spentByEnvelope.get("env-1")).toBe(500);
    expect(spend.spentByEnvelope.has("env-2")).toBe(false);
    expect(spend.unmapped).toHaveLength(0);

    const mappingSql = queries.find((q) => q.includes("FROM envelope_transaction_mappings"));
    expect(mappingSql).toContain("transaction_id IN");
  });
});

describe("computeZeroBasedSpendForUsers — month-bounded mapping read", () => {
  it("bounds the mapping query to the month's transaction ids and ignores an out-of-window mapping", async () => {
    const { env, queries } = fakeDb({
      mappingSqlMarker: "FROM zero_based_transaction_mappings",
      mappingRowTxnIdKey: "transaction_id",
      mappingRows: [
        { user_id: USER, transaction_id: IN_WINDOW_TXN.id, category_id: "cat-1", source: "manual" },
        { user_id: USER, transaction_id: OUT_OF_WINDOW_TXN_ID, category_id: "cat-2", source: "manual" },
      ],
    });

    const out = await computeZeroBasedSpendForUsers([USER], env, MONTH_START);
    const spend = out.get(USER)!;

    expect(spend.spentByCategory.get("cat-1")).toBe(500);
    expect(spend.spentByCategory.has("cat-2")).toBe(false);
    expect(spend.unmapped).toHaveLength(0);

    const mappingSql = queries.find((q) => q.includes("FROM zero_based_transaction_mappings"));
    expect(mappingSql).toContain("transaction_id IN");
  });
});

describe("computeFiftyThirtyTwentySpendForUsers — month-bounded mapping read", () => {
  it("bounds the mapping query to the month's transaction ids and ignores an out-of-window mapping", async () => {
    const { env, queries } = fakeDb({
      mappingSqlMarker: "FROM fifty_thirty_twenty_mappings",
      mappingRowTxnIdKey: "transaction_id",
      mappingRows: [
        { user_id: USER, transaction_id: IN_WINDOW_TXN.id, bucket: "needs", source: "manual" },
        { user_id: USER, transaction_id: OUT_OF_WINDOW_TXN_ID, bucket: "wants", source: "manual" },
      ],
    });

    const out = await computeFiftyThirtyTwentySpendForUsers([USER], env, MONTH_START);
    const spend = out.get(USER)!;

    expect(spend.spentByBucket.needs).toBe(500);
    expect(spend.spentByBucket.wants).toBe(0);
    expect(spend.unmapped).toHaveLength(0);

    const mappingSql = queries.find((q) => q.includes("FROM fifty_thirty_twenty_mappings"));
    expect(mappingSql).toContain("transaction_id IN");
  });
});

describe("computeCustomSpendForUsers — month-bounded mapping read", () => {
  it("bounds the mapping query to the month's transaction ids and ignores an out-of-window mapping", async () => {
    const { env, queries } = fakeDb({
      mappingSqlMarker: "FROM custom_method_mappings",
      mappingRowTxnIdKey: "transaction_id",
      mappingRows: [
        { user_id: USER, transaction_id: IN_WINDOW_TXN.id, bucket_id: "bucket-1", source: "manual" },
        { user_id: USER, transaction_id: OUT_OF_WINDOW_TXN_ID, bucket_id: "bucket-2", source: "manual" },
      ],
    });

    const out = await computeCustomSpendForUsers([USER], env, MONTH_START);
    const spend = out.get(USER)!;

    expect(spend.spentByBucket.get("bucket-1")).toBe(500);
    expect(spend.spentByBucket.has("bucket-2")).toBe(false);
    expect(spend.unmapped).toHaveLength(0);

    const mappingSql = queries.find((q) => q.includes("FROM custom_method_mappings"));
    expect(mappingSql).toContain("transaction_id IN");
  });
});
