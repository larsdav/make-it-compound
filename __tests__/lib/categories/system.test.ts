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

import {
  ensureSystemCategories,
  getTransferCategoryIds,
  transferExclusionClause,
} from "@/lib/categories/system";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("ensureSystemCategories", () => {
  it("creates all three system categories when none exist", async () => {
    dbCore._stmt.first.mockResolvedValue(null);
    dbCore._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    const ids = await ensureSystemCategories("user-1", env);

    expect(ids.ccPaymentId).toMatch(/.+/);
    expect(ids.accountTransferId).toMatch(/.+/);
    expect(ids.interestId).toMatch(/.+/);
    expect(ids.rewardId).toMatch(/.+/);
    expect(new Set([ids.ccPaymentId, ids.accountTransferId, ids.interestId, ids.rewardId]).size).toBe(4);
    const insertCalls = dbCore.prepare.mock.calls.filter((c) => /INSERT/.test(c[0]));
    expect(insertCalls.length).toBe(4);
  });

  it("returns existing IDs without inserting when categories already exist", async () => {
    dbCore._stmt.first
      .mockResolvedValueOnce({ id: "existing-cc" })
      .mockResolvedValueOnce({ id: "existing-acct-xfer" })
      .mockResolvedValueOnce({ id: "existing-interest" })
      .mockResolvedValueOnce({ id: "existing-reward" });

    const ids = await ensureSystemCategories("user-1", env);
    expect(ids.ccPaymentId).toBe("existing-cc");
    expect(ids.accountTransferId).toBe("existing-acct-xfer");
    expect(ids.interestId).toBe("existing-interest");
    expect(ids.rewardId).toBe("existing-reward");
  });

  it("back-fills kind on pre-migration rows sharing the same name", async () => {
    dbCore._stmt.first
      .mockResolvedValueOnce({ id: "legacy-row" })
      .mockResolvedValueOnce({ id: "legacy-row-2" })
      .mockResolvedValueOnce({ id: "legacy-row-3" })
      .mockResolvedValueOnce({ id: "legacy-row-4" });

    await ensureSystemCategories("user-1", env);

    const updateCalls = dbCore.prepare.mock.calls.filter((c) => /UPDATE categories SET kind/.test(c[0]));
    expect(updateCalls.length).toBe(4);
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
