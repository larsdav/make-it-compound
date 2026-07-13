/**
 * Tests for the KV cache layer added to lib/wealth-building.ts.
 *
 * Contracts:
 *   - getWealthBuildingTotals: cache HIT returns parsed totals without touching
 *     D1 or the ledger.
 *   - cache MISS with no flow_role categories → caches + returns zeros.
 *   - cache MISS with categories + sums → computes, splits saving/investing,
 *     caches the result.
 *   - invalidateWealthBuildingCaches: prefix-deletes the scope's wealth keys.
 */

import { getWealthBuildingTotals, invalidateWealthBuildingCaches } from "@/lib/wealth-building";
import type { HouseholdReadScope } from "@/lib/household";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

// Ledger mock — controlled statement for the sums query.
const ledgerStmt = { bind: jest.fn(), all: jest.fn() };
ledgerStmt.bind.mockReturnValue(ledgerStmt);
const ledgerDb = { prepare: jest.fn(() => ledgerStmt) };
jest.mock("@/lib/db/ledger", () => ({ ledgerForUser: () => ledgerDb }));

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const soloScope: HouseholdReadScope = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };
// Cache keys are month-anchored (calendar-month window rolls at the UTC month).
const month = new Date().toISOString().slice(0, 7);

beforeEach(() => {
  jest.clearAllMocks();
  ledgerStmt.bind.mockReturnValue(ledgerStmt);
  ledgerStmt.all.mockResolvedValue({ results: [] });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.list.mockResolvedValue({ keys: [], list_complete: true, cursor: undefined });
});

describe("getWealthBuildingTotals caching", () => {
  it("returns cached totals without touching D1 or the ledger on a HIT", async () => {
    env.KV_CACHE.get.mockResolvedValue(JSON.stringify({ savingCents: 500, investingCents: 250, totalCents: 750 }));
    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 500, investingCents: 250, totalCents: 750 });
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
    expect(ledgerDb.prepare).not.toHaveBeenCalled();
  });

  it("caches and returns zeros when there are no flow_role categories", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 0, investingCents: 0, totalCents: 0 });
    expect(ledgerDb.prepare).not.toHaveBeenCalled(); // short-circuits before the sum
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `wealth:${USER_A}:1:${month}`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("computes + caches saving/investing split on a MISS", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { id: "cat-save", flow_role: "saving" },
        { id: "cat-inv",  flow_role: "investing" },
      ],
      meta: {}, success: true,
    });
    ledgerStmt.all.mockResolvedValue({
      results: [
        { category_id: "cat-save", cents: 1000 },
        { category_id: "cat-inv",  cents: 400 },
      ],
    });

    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 1000, investingCents: 400, totalCents: 1400 });
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `wealth:${USER_A}:1:${month}`,
      JSON.stringify(result),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });
});

describe("invalidateWealthBuildingCaches", () => {
  it("prefix-lists and deletes the scope's wealth keys", async () => {
    env.KV_CACHE.list.mockResolvedValue({
      keys: [{ name: `wealth:${USER_A}:1:${month}` }],
      list_complete: true,
      cursor: undefined,
    });
    await invalidateWealthBuildingCaches(USER_A, env as never, soloScope);
    expect(env.KV_CACHE.list).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: `wealth:${USER_A}:` }),
    );
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`wealth:${USER_A}:1:${month}`);
  });
});
