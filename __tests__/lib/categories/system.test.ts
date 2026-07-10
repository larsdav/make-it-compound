/**
 * Tests for ensureSystemCategories + transferExclusionClause.
 */

import { mockD1Database } from "../../../__mocks__/cfEnvMock";

const dbCore = mockD1Database();
const env = { DB_CORE: dbCore } as unknown as Parameters<typeof ensureSystemCategories>[1];

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: () => Promise.resolve(env),
  getEnv:      () => env,
}));

// Category-cache invalidation contract: ensureSystemCategories busts the
// per-user categories KV cache when (and only when) it wrote rows.
const mockInvalidateCategories = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/categories-cache", () => ({
  invalidateCategoriesForUser: (...a: unknown[]) => mockInvalidateCategories(...a),
}));

import {
  ensureSystemCategories,
  getTransferCategoryIds,
  transferExclusionClause,
  budgetSpendExclusionClause,
  getCashflowExcludedCategoryIdsForUsers,
} from "@/lib/categories/system";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("ensureSystemCategories", () => {
  it("creates all four system categories when none exist (1 SELECT + 1 batched write)", async () => {
    // Single lookup returns no existing rows.
    dbCore._stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });

    const ids = await ensureSystemCategories("user-1", env);

    expect(ids.ccPaymentId).toMatch(/.+/);
    expect(ids.accountTransferId).toMatch(/.+/);
    expect(ids.interestId).toMatch(/.+/);
    expect(ids.rewardId).toMatch(/.+/);
    expect(new Set([ids.ccPaymentId, ids.accountTransferId, ids.interestId, ids.rewardId]).size).toBe(4);

    // Exactly one SELECT (against the four names) — not four findOrCreate reads.
    const selectCalls = dbCore.prepare.mock.calls.filter((c) => /SELECT id, name, kind FROM categories/.test(c[0]));
    expect(selectCalls.length).toBe(1);
    // Four INSERTs, dispatched through a single batch.
    const insertCalls = dbCore.prepare.mock.calls.filter((c) => /INSERT/.test(c[0]));
    expect(insertCalls.length).toBe(4);
    expect(dbCore.batch).toHaveBeenCalledTimes(1);
    expect(dbCore.batch.mock.calls[0]![0]).toHaveLength(4);
    // New category rows → the per-user categories KV cache must be busted
    // (audit 2026-07-01 TXN-6), or pickers/resolvers miss the new system
    // categories for up to the cache TTL.
    expect(mockInvalidateCategories).toHaveBeenCalledTimes(1);
    expect(mockInvalidateCategories).toHaveBeenCalledWith("user-1", env);
  });

  it("returns existing IDs without writing when categories already exist with the right kind", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [
        { id: "existing-cc",         name: "Credit card payment", kind: "transfer" },
        { id: "existing-acct-xfer",  name: "Account transfer",    kind: "transfer" },
        { id: "existing-interest",   name: "Interest paid",       kind: "interest" },
        { id: "existing-reward",     name: "Card reward",         kind: "reward"   },
      ],
      meta: {},
      success: true,
    });

    const ids = await ensureSystemCategories("user-1", env);
    expect(ids.ccPaymentId).toBe("existing-cc");
    expect(ids.accountTransferId).toBe("existing-acct-xfer");
    expect(ids.interestId).toBe("existing-interest");
    expect(ids.rewardId).toBe("existing-reward");

    // No INSERTs, no UPDATEs, and no batch on the steady-state path.
    const writeCalls = dbCore.prepare.mock.calls.filter((c) => /INSERT|UPDATE/.test(c[0]));
    expect(writeCalls.length).toBe(0);
    expect(dbCore.batch).not.toHaveBeenCalled();
    // Steady state wrote nothing → no cache bust (this runs on every Plaid
    // sync; an unconditional bust would defeat the categories cache).
    expect(mockInvalidateCategories).not.toHaveBeenCalled();
  });

  it("back-fills kind only on pre-migration rows whose kind diverges", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [
        // Two legacy rows with a stale/empty kind, two already correct.
        { id: "legacy-cc",       name: "Credit card payment", kind: "expense"  },
        { id: "ok-acct-xfer",    name: "Account transfer",    kind: "transfer" },
        { id: "legacy-interest", name: "Interest paid",       kind: ""         },
        { id: "ok-reward",       name: "Card reward",         kind: "reward"   },
      ],
      meta: {},
      success: true,
    });

    await ensureSystemCategories("user-1", env);

    const updateCalls = dbCore.prepare.mock.calls.filter((c) => /UPDATE categories SET kind/.test(c[0]));
    expect(updateCalls.length).toBe(2);
    // Only the two kind-fixes go through the batch — no spurious inserts.
    expect(dbCore.batch).toHaveBeenCalledTimes(1);
    expect(dbCore.batch.mock.calls[0]![0]).toHaveLength(2);
    // kind backfill is a category UPDATE → cache bust required.
    expect(mockInvalidateCategories).toHaveBeenCalledTimes(1);
    expect(mockInvalidateCategories).toHaveBeenCalledWith("user-1", env);
  });
});

describe("transferExclusionClause", () => {
  it("returns empty sql + binds when there are no transfer categories (preserves prepared statement)", () => {
    const { sql, binds } = transferExclusionClause([]);
    expect(sql).toBe("");
    expect(binds).toEqual([]);
  });

  it("returns AND NOT IN clause with matching placeholders when ids are present", () => {
    const { sql, binds } = transferExclusionClause(["a", "b", "c"]);
    expect(sql).toBe(" AND (category_id IS NULL OR category_id NOT IN (?,?,?))");
    expect(binds).toEqual(["a", "b", "c"]);
  });

  it("preserves null-category rows in the result set", () => {
    // The clause includes `category_id IS NULL OR ...` so uncategorized
    // transactions are NOT silently dropped from spending totals.
    const { sql } = transferExclusionClause(["x"]);
    expect(sql).toMatch(/IS NULL/);
  });
});

describe("budgetSpendExclusionClause", () => {
  it("adds the one-off filter even with no transfer categories", () => {
    const { sql, binds } = budgetSpendExclusionClause([]);
    expect(sql).toBe(" AND excluded_from_rate = 0");
    expect(binds).toEqual([]);
  });

  it("combines the transfer NOT IN clause with the one-off filter", () => {
    const { sql, binds } = budgetSpendExclusionClause(["a", "b"]);
    expect(sql).toBe(
      " AND (category_id IS NULL OR category_id NOT IN (?,?)) AND excluded_from_rate = 0",
    );
    expect(binds).toEqual(["a", "b"]);
  });
});

describe("getTransferCategoryIds", () => {
  it("returns an array of category ids filtered to kind = transfer", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "t1" }, { id: "t2" }],
      success: true,
      meta: {},
    });
    const ids = await getTransferCategoryIds("user-1", env);
    expect(ids).toEqual(["t1", "t2"]);
    expect(dbCore.prepare).toHaveBeenCalledWith(expect.stringContaining("kind = 'transfer'"));
  });

  it("returns empty array when no transfer categories exist", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({ results: [], success: true, meta: {} });
    const ids = await getTransferCategoryIds("user-1", env);
    expect(ids).toEqual([]);
  });
});

/**
 * getCashflowExcludedCategoryIdsForUsers (2026-07-10): now backed internally
 * by a React.cache()-wrapped helper keyed on a SORTED, JOINED STRING of user
 * ids rather than the array argument itself — an array argument would defeat
 * React.cache()'s identity-based keying outright, since nearly every call
 * site builds `userIds` fresh (a roster expansion, a `[userId]` literal, a
 * client-id list) with a new reference each time. These tests pin that the
 * exported function's behavior/output is unaffected by that internal
 * array→string→array round trip — same results, same empty-input
 * short-circuit, same result regardless of input order.
 *
 * NOT tested here: an actual cache HIT reducing D1 calls. Verified directly
 * (a standalone react `cache()` probe under this repo's Jest config) that
 * React.cache() does NOT memoize outside a real request/render — it's a
 * transparent pass-through in Jest/Node, matching this codebase's own
 * documented understanding ("Outside a request scope … cache() is a
 * transparent pass-through", lib/household.ts). The already-shipped sibling
 * getTransferCategoryIds above has no such test for the same reason — the
 * memoization payoff only materializes under Next.js's real per-request
 * dispatcher, which Jest doesn't provide.
 */
describe("getCashflowExcludedCategoryIdsForUsers", () => {
  it("returns the union of transfer+reward category ids for the listed users", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "cat-a" }, { id: "cat-b" }],
      success: true,
      meta: {},
    });
    const ids = await getCashflowExcludedCategoryIdsForUsers(["user-1", "user-2"], env);
    expect(ids).toEqual(["cat-a", "cat-b"]);
    expect(dbCore.prepare).toHaveBeenCalledWith(expect.stringContaining("kind IN ('transfer','reward')"));
  });

  it("returns an empty array and never touches D1 for an empty user list", async () => {
    const ids = await getCashflowExcludedCategoryIdsForUsers([], env);
    expect(ids).toEqual([]);
    expect(dbCore.prepare).not.toHaveBeenCalled();
  });

  it("returns the same result regardless of input array order", async () => {
    dbCore._stmt.all.mockResolvedValueOnce({ results: [{ id: "cat-a" }], success: true, meta: {} });
    const forward = await getCashflowExcludedCategoryIdsForUsers(["user-1", "user-2"], env);

    dbCore._stmt.all.mockResolvedValueOnce({ results: [{ id: "cat-a" }], success: true, meta: {} });
    const reversed = await getCashflowExcludedCategoryIdsForUsers(["user-2", "user-1"], env);

    expect(forward).toEqual(["cat-a"]);
    expect(reversed).toEqual(["cat-a"]);
  });

  it("still chunks under D1's bound-parameter limit for a large user list (>90)", async () => {
    const manyUsers = Array.from({ length: 95 }, (_, i) => `user-${i}`);
    dbCore._stmt.all
      .mockResolvedValueOnce({ results: [{ id: "cat-a" }], success: true, meta: {} })
      .mockResolvedValueOnce({ results: [{ id: "cat-b" }], success: true, meta: {} });

    const ids = await getCashflowExcludedCategoryIdsForUsers(manyUsers, env);

    expect(ids).toEqual(["cat-a", "cat-b"]);
    // 95 ids at CHUNK=90 → two prepared queries (90 + 5).
    const selectCalls = dbCore.prepare.mock.calls.filter((c) =>
      /SELECT id FROM categories WHERE user_id IN/.test(c[0]),
    );
    expect(selectCalls.length).toBe(2);
  });
});
