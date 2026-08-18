/**
 * Tests for the KV cache layer added to lib/wealth-building.ts.
 *
 * Contracts:
 *   - getWealthBuildingTotals: cache HIT returns parsed totals without touching
 *     D1 or the ledger.
 *   - cache MISS with nothing to count → caches + returns zeros (the signal the
 *     dashboard uses to auto-hide the card).
 *   - cache MISS with categories + sums → computes, splits saving/investing,
 *     caches the result.
 *   - invalidateWealthBuildingCaches: prefix-deletes the scope's wealth keys.
 *
 * Both D1 bindings route by SQL text: the earmarked sum is direction-aware
 * ([[lib/savings/earmarked]]) and issues several dependent queries — categories,
 * accounts, candidate legs, then optionally pairs/opposing legs — so a single
 * shared statement mock can't express a scenario.
 */

import { getWealthBuildingTotals, invalidateWealthBuildingCaches } from "@/lib/wealth-building";
import type { HouseholdReadScope } from "@/lib/household";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

function routingStmt(results: unknown[]) {
  const stmt: Record<string, unknown> = {
    bind: jest.fn(() => stmt),
    all: jest.fn().mockResolvedValue({ results, meta: {}, success: true }),
    first: jest.fn().mockResolvedValue(null),
    run: jest.fn().mockResolvedValue({ success: true, meta: { changes: 0 } }),
  };
  return stmt;
}

/** SQL fragment → rows. First match wins; unmatched queries return []. */
const ledgerRoutes: Array<[string, unknown[]]> = [];
const ledgerDb = {
  prepare: jest.fn((sql: string) =>
    routingStmt(ledgerRoutes.find(([frag]) => sql.includes(frag))?.[1] ?? []),
  ),
};
jest.mock("@/lib/db/ledger", () => ({ ledgerForUser: () => ledgerDb }));

const env = createMockEnv();
const coreRoutes: Array<[string, unknown[]]> = [];

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const soloScope: HouseholdReadScope = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };
// Cache keys are month-anchored (calendar-month window rolls at the UTC month).
const month = new Date().toISOString().slice(0, 7);

beforeEach(() => {
  jest.clearAllMocks();
  ledgerRoutes.length = 0;
  coreRoutes.length = 0;
  env.DB_CORE.prepare.mockImplementation((sql: string) =>
    routingStmt(coreRoutes.find(([frag]) => sql.includes(frag))?.[1] ?? []),
  );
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

  it("caches and returns zeros when there is nothing to count", async () => {
    // No flow_role categories AND no accounts → nothing to sum on either path.
    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 0, investingCents: 0, totalCents: 0 });
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `wealth:${USER_A}:1:${month}`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("computes + caches saving/investing split on a MISS", async () => {
    coreRoutes.push(
      ["FROM categories", [
        { id: "cat-save", flow_role: "saving" },
        { id: "cat-inv", flow_role: "investing" },
      ]],
      ["FROM accounts", [{ id: "acct-checking", type: "depository", subtype: "checking" }]],
    );
    ledgerRoutes.push(["amount_cents > 0", [
      { id: "t1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 1000, date: "2000-01-02" },
      { id: "t2", account_id: "acct-checking", category_id: "cat-inv", amount_cents: 400, date: "2000-01-03" },
    ]]);

    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 1000, investingCents: 400, totalCents: 1400 });
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `wealth:${USER_A}:1:${month}`,
      JSON.stringify(result),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("does not credit a withdrawal out of a linked savings account", async () => {
    // Same shape as the split test, but the leg leaves the SAVINGS account and
    // lands in checking — money coming out of savings, not going in.
    coreRoutes.push(
      ["FROM categories", [{ id: "cat-save", flow_role: "saving" }]],
      ["FROM accounts", [
        { id: "acct-checking", type: "depository", subtype: "checking" },
        { id: "acct-savings", type: "depository", subtype: "savings" },
      ]],
    );
    ledgerRoutes.push(
      ["amount_cents > 0", [
        { id: "t-wd", account_id: "acct-savings", category_id: "cat-save", amount_cents: 150_000, date: "2000-01-16" },
      ]],
      ["amount_cents IN (", [
        { id: "t-wd-in", account_id: "acct-checking", category_id: null, amount_cents: -150_000, date: "2000-01-16" },
      ]],
    );

    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 0, investingCents: 0, totalCents: 0 });
  });

  it("counts a paycheck split deposited straight into a linked savings account", async () => {
    // No flow_role categories at all — this money is saved without ever being
    // a transfer, so the card must still surface it.
    coreRoutes.push(
      ["is_income = 1", [{ id: "cat-paycheck" }]],
      ["FROM accounts", [{ id: "acct-savings", type: "depository", subtype: "savings" }]],
    );
    ledgerRoutes.push(["SUM(-amount_cents)", [{ account_id: "acct-savings", cents: 25_000 }]]);

    const result = await getWealthBuildingTotals(USER_A, 1, env as never, soloScope);
    expect(result).toEqual({ savingCents: 25_000, investingCents: 0, totalCents: 25_000 });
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
