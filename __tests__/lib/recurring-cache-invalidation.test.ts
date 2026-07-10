/**
 * Tests for lib/recurring.ts's invalidateRecurringCaches — the 2026-07-10 perf
 * fix that collapses what used to be up to SIX independent getHouseholdReadScope
 * resolutions (the four scopeKey() calls, plus one each inside
 * invalidateDashboardAggCaches and invalidateWealthBuildingCaches) down to
 * exactly ONE, resolved up front in invalidateRecurringCaches and threaded
 * through every downstream call via a new optional `scope` parameter.
 *
 * This exercises the REAL invalidateDashboardAggCaches (lib/dashboard-agg-cache.ts)
 * and invalidateWealthBuildingCaches (lib/wealth-building.ts) implementations —
 * not mocked away — so the "exactly once" assertion covers the full call graph
 * invalidateRecurringCaches fans out to, not just its own scopeKey() calls.
 *
 * Note on scope: React.cache() (used to wrap getHouseholdReadScope in
 * lib/household.ts) does NOT memoize outside a real request/render — it's a
 * transparent pass-through in Jest/Node (verified directly: two sequential
 * calls with identical arguments each invoke the wrapped function). So this
 * "exactly once" guarantee has to come from the CODE STRUCTURE — resolving
 * the scope once and threading it as an explicit parameter — not from
 * React.cache() incidentally deduping repeat calls. That's exactly what these
 * tests pin.
 */

import type { HouseholdReadScope } from "@/lib/household";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const mockGetScope = jest.fn();
jest.mock("@/lib/household", () => ({
  ...jest.requireActual("@/lib/household"),
  getHouseholdReadScope: (...args: unknown[]) => mockGetScope(...args),
}));

import { invalidateRecurringCaches } from "@/lib/recurring";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HID    = "hhhhhhhh-hhhh-4hhh-8hhh-hhhhhhhhhhhh";

const soloScope: HouseholdReadScope = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };
const hhScope:   HouseholdReadScope = { userIds: [USER_A, USER_B], isShared: true, ownerId: USER_A, householdId: HID };

const month = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetScope.mockResolvedValue(soloScope);
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.delete.mockResolvedValue(undefined);
  env.KV_CACHE.list.mockResolvedValue({ keys: [], list_complete: true, cursor: undefined });
});

describe("invalidateRecurringCaches — household scope resolution (perf fix)", () => {
  it("resolves getHouseholdReadScope exactly ONCE per call, even though six downstream key builders/invalidators need it", async () => {
    await invalidateRecurringCaches(USER_A, env as never);

    expect(mockGetScope).toHaveBeenCalledTimes(1);
    expect(mockGetScope).toHaveBeenCalledWith(USER_A, env);
  });

  it("still deletes all four recurring-family keys plus the two dashboard-agg keys, and prefix-deletes the wealth key, for a solo user", async () => {
    await invalidateRecurringCaches(USER_A, env as never);

    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`recurring:${USER_A}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`bills:${USER_A}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`income:${USER_A}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`recurring-badges:${USER_A}:${month}`);
    // Threaded scope reaches invalidateDashboardAggCaches too (lib/dashboard-agg-cache.ts).
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-cf:${USER_A}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-prevagg:${USER_A}:${month}`);
    // Threaded scope reaches invalidateWealthBuildingCaches too (lib/wealth-building.ts),
    // which prefix-deletes via KV_CACHE.list rather than a single direct key.
    expect(env.KV_CACHE.list).toHaveBeenCalledWith(expect.objectContaining({ prefix: `wealth:${USER_A}:` }));
  });

  it("keys every downstream delete off hh:<householdId> — and still resolves scope only once — for a household user", async () => {
    mockGetScope.mockResolvedValue(hhScope);

    await invalidateRecurringCaches(USER_A, env as never);

    expect(mockGetScope).toHaveBeenCalledTimes(1);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`recurring:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`bills:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`income:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`recurring-badges:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-cf:hh:${HID}:${month}`);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`dash-prevagg:hh:${HID}:${month}`);
    expect(env.KV_CACHE.list).toHaveBeenCalledWith(expect.objectContaining({ prefix: `wealth:hh:${HID}:` }));
  });

  it("resolves scope exactly once per call across repeated invocations (no accidental module-level leakage)", async () => {
    await invalidateRecurringCaches(USER_A, env as never);
    await invalidateRecurringCaches(USER_A, env as never);

    expect(mockGetScope).toHaveBeenCalledTimes(2);
  });
});
