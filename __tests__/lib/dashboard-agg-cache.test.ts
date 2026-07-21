/**
 * Tests for lib/dashboard-agg-cache.ts
 *
 * Contracts:
 *   - getDashboardCashflowAgg / getDashboardPrevAgg: cache HIT returns parsed
 *     data without touching the ledger.
 *   - cache MISS queries the ledger and stores the result in KV (month-keyed,
 *     scope-discriminated key) with a TTL.
 *   - corrupted KV JSON falls through to a recompute.
 *   - household scope keys on hh:<householdId>; solo keys on the user id.
 *   - invalidateDashboardAggCaches deletes BOTH keys for the resolved scope.
 */

import {
  getDashboardCashflowAgg,
  getDashboardPrevAgg,
  getDashboardChannelAgg,
  invalidateDashboardAggCaches,
} from "@/lib/dashboard-agg-cache";
import type { HouseholdReadScope } from "@/lib/household";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

// Deterministic ledger mock — ledgerForUser returns our controlled statement.
const ledgerStmt = {
  bind: jest.fn(),
  all:  jest.fn(),
};
ledgerStmt.bind.mockReturnValue(ledgerStmt);
const ledgerDb = { prepare: jest.fn(() => ledgerStmt) };
jest.mock("@/lib/db/ledger", () => ({ ledgerForUser: () => ledgerDb }));

// transferExclusionClause is a pure helper — stub to a fixed fragment so the
// SQL string is stable and we don't depend on its internals.
jest.mock("@/lib/categories/system", () => ({
  transferExclusionClause: () => ({ sql: "", binds: [] }),
}));

// Only invalidateDashboardAggCaches resolves scope itself.
const mockGetScope = jest.fn();
jest.mock("@/lib/household", () => ({
  ...jest.requireActual("@/lib/household"),
  getHouseholdReadScope: (...args: unknown[]) => mockGetScope(...args),
}));

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HID    = "hhhhhhhh-hhhh-4hhh-8hhh-hhhhhhhhhhhh";

const soloScope: HouseholdReadScope = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };
const hhScope:   HouseholdReadScope = { userIds: [USER_A, "x"], isShared: true, ownerId: USER_A, householdId: HID };

const month = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;

beforeEach(() => {
  jest.clearAllMocks();
  ledgerStmt.bind.mockReturnValue(ledgerStmt);
  ledgerStmt.all.mockResolvedValue({ results: [] });
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.delete.mockResolvedValue(undefined);
});

describe("getDashboardCashflowAgg", () => {
  it("returns cached data without querying the ledger on a HIT", async () => {
    env.KV_CACHE.get.mockResolvedValue(JSON.stringify([{ month: "2026-01", income: 100, expense: 50 }]));
    const result = await getDashboardCashflowAgg(USER_A, env as never, soloScope, [], "2026-01-01");
    expect(result).toEqual([{ month: "2026-01", income: 100, expense: 50 }]);
    expect(ledgerDb.prepare).not.toHaveBeenCalled();
  });

  it("queries the ledger on a MISS and stores under dash-cf:<userId>:<month>", async () => {
    ledgerStmt.all.mockResolvedValue({ results: [{ month: "2026-02", income: 9, expense: 3 }] });
    const result = await getDashboardCashflowAgg(USER_A, env as never, soloScope, [], "2026-01-01");
    expect(result).toHaveLength(1);
    expect(ledgerDb.prepare).toHaveBeenCalled();
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `dash-cf:${USER_A}:${month}`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("keys on hh:<householdId> for a household scope", async () => {
    await getDashboardCashflowAgg(USER_A, env as never, hhScope, [], "2026-01-01");
    expect(env.KV_CACHE.get).toHaveBeenCalledWith(`dash-cf:hh:${HID}:${month}`);
  });

  it("falls through to the ledger when cached JSON is corrupt", async () => {
    env.KV_CACHE.get.mockResolvedValue("not-json{{");
    const result = await getDashboardCashflowAgg(USER_A, env as never, soloScope, [], "2026-01-01");
    expect(result).toEqual([]);
    expect(ledgerDb.prepare).toHaveBeenCalled();
  });
});

describe("getDashboardPrevAgg", () => {
  it("queries the ledger on a MISS and stores under dash-prevagg:<userId>:<month>", async () => {
    ledgerStmt.all.mockResolvedValue({ results: [{ category_id: "c1", month: "2026-01", spent: 42 }] });
    const result = await getDashboardPrevAgg(USER_A, env as never, soloScope, [], "2025-11-01", "2026-02-01");
    expect(result).toHaveLength(1);
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `dash-prevagg:${USER_A}:${month}`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });
});

describe("getDashboardChannelAgg", () => {
  it("returns cached data without querying the ledger on a HIT", async () => {
    env.KV_CACHE.get.mockResolvedValue(JSON.stringify([{ payment_channel: "online", amount: 500 }]));
    const result = await getDashboardChannelAgg(USER_A, env as never, soloScope, [], "2026-01-01");
    expect(result).toEqual([{ payment_channel: "online", amount: 500 }]);
    expect(ledgerDb.prepare).not.toHaveBeenCalled();
  });

  it("queries the ledger on a MISS and stores under dash-channel:<userId>:<month>", async () => {
    ledgerStmt.all.mockResolvedValue({
      results: [{ payment_channel: "in store", amount: 1200 }, { payment_channel: "online", amount: 800 }],
    });
    const result = await getDashboardChannelAgg(USER_A, env as never, soloScope, [], "2026-01-01");
    expect(result).toHaveLength(2);
    expect(ledgerDb.prepare).toHaveBeenCalled();
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `dash-channel:${USER_A}:${month}`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("keys on hh:<householdId> for a household scope", async () => {
    await getDashboardChannelAgg(USER_A, env as never, hhScope, [], "2026-01-01");
    expect(env.KV_CACHE.get).toHaveBeenCalledWith(`dash-channel:hh:${HID}:${month}`);
  });

  it("falls through to the ledger when cached JSON is corrupt", async () => {
    env.KV_CACHE.get.mockResolvedValue("not-json{{");
    const result = await getDashboardChannelAgg(USER_A, env as never, soloScope, [], "2026-01-01");
    expect(result).toEqual([]);
    expect(ledgerDb.prepare).toHaveBeenCalled();
  });
});

describe("invalidateDashboardAggCaches", () => {
  it("deletes the cashflow, prevagg, AND channel keys for the resolved scope", async () => {
    mockGetScope.mockResolvedValue(soloScope);
    await invalidateDashboardAggCaches(USER_A, env as never);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-cf:${USER_A}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-prevagg:${USER_A}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-channel:${USER_A}:${month}`);
  });

  // 2026-07-10 perf fix: invalidateRecurringCaches (lib/recurring.ts) resolves
  // the household scope ONCE and threads it into this function via a new
  // optional third parameter, instead of every downstream invalidator
  // re-resolving getHouseholdReadScope for the identical answer. Backward
  // compatible — the test above (no scope passed) still resolves its own.
  it("uses a pre-resolved scope directly and skips getHouseholdReadScope entirely when one is passed", async () => {
    await invalidateDashboardAggCaches(USER_A, env as never, hhScope);
    expect(mockGetScope).not.toHaveBeenCalled();
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-cf:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-prevagg:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-channel:hh:${HID}:${month}`);
  });

  it("falls back to resolving its own scope when the third argument is omitted", async () => {
    mockGetScope.mockResolvedValue(hhScope);
    await invalidateDashboardAggCaches(USER_A, env as never);
    expect(mockGetScope).toHaveBeenCalledTimes(1);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-cf:hh:${HID}:${month}`);
  });
});
