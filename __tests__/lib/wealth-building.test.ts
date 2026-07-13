import { createMockEnv } from "../../__mocks__/cfEnvMock";

let scopeUserIds = ["user-1"];
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: scopeUserIds, isShared: scopeUserIds.length > 1, ownerId: null, householdId: scopeUserIds.length > 1 ? "hh" : null }),
  householdScopeSql: () => ({ whereClause: "user_id IN (?)", binds: scopeUserIds }),
}));

import { getWealthBuildingTotals } from "@/lib/wealth-building";

const env = createMockEnv() as unknown as Parameters<typeof getWealthBuildingTotals>[2];

type Cat = { id: string; flow_role: string };
type Sum = { category_id: string; cents: number };

const coreAll  = (env.DB_CORE   as unknown as { _stmt: { all: jest.Mock } })._stmt.all;
const ledgerAll = (env.DB_LEDGER as unknown as { _stmt: { all: jest.Mock } })._stmt.all;

/** Prime the two reads in order: DB_CORE categories, then DB_LEDGER sums. */
function prime(cats: Cat[], sums: Sum[]) {
  coreAll.mockResolvedValue({ results: cats, meta: {}, success: true });
  ledgerAll.mockResolvedValue({ results: sums, meta: {}, success: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  scopeUserIds = ["user-1"];
});

describe("getWealthBuildingTotals", () => {
  test("splits saving vs investing and sums the total", async () => {
    prime(
      [{ id: "cat-save", flow_role: "saving" }, { id: "cat-inv", flow_role: "investing" }],
      [{ category_id: "cat-save", cents: 40_000 }, { category_id: "cat-inv", cents: 60_000 }],
    );
    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 40_000, investingCents: 60_000, totalCents: 100_000 });
  });

  test("returns zeros (and never queries the ledger) when no tagged categories", async () => {
    prime([], []);
    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 0, investingCents: 0, totalCents: 0 });
    // No category IDs → the ledger sum is skipped entirely.
    expect(ledgerAll).not.toHaveBeenCalled();
  });

  test("ignores ledger rows for an untagged category id (defensive)", async () => {
    prime(
      [{ id: "cat-save", flow_role: "saving" }],
      [{ category_id: "cat-save", cents: 25_000 }, { category_id: "cat-unknown", cents: 99_000 }],
    );
    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 25_000, investingCents: 0, totalCents: 25_000 });
  });

  test("only-investing tagged category yields a saving of 0", async () => {
    prime(
      [{ id: "cat-inv", flow_role: "investing" }],
      [{ category_id: "cat-inv", cents: 12_345 }],
    );
    const r = await getWealthBuildingTotals("user-1", 3, env);
    expect(r).toEqual({ savingCents: 0, investingCents: 12_345, totalCents: 12_345 });
  });

  describe("calendar-month window", () => {
    // The card is labeled "This Month" — the cutoff must be the first of the
    // current UTC calendar month, NOT a rolling 30-day lookback (the pre-
    // 2026-07-13 behavior, which showed mid-June transfers into mid-July).
    const ledgerBind = (env.DB_LEDGER as unknown as { _stmt: { bind: jest.Mock } })._stmt.bind;

    afterEach(() => jest.useRealTimers());

    test("monthsBack=1 cuts off at the first of the current UTC month", async () => {
      jest.useFakeTimers({ now: new Date("2026-07-13T12:00:00Z") });
      prime([{ id: "cat-save", flow_role: "saving" }], []);
      await getWealthBuildingTotals("user-1", 1, env);
      expect(ledgerBind.mock.calls.at(-1)).toContain("2026-07-01");
    });

    test("monthsBack=3 spans the current month plus two whole prior months, across a year boundary", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-05T12:00:00Z") });
      prime([{ id: "cat-save", flow_role: "saving" }], []);
      await getWealthBuildingTotals("user-1", 3, env);
      expect(ledgerBind.mock.calls.at(-1)).toContain("2025-11-01");
    });
  });

  test("the ledger sum counts only the funding outflow leg (amount_cents > 0)", async () => {
    // Both legs of a fully-connected transfer tagged with the same category must
    // not cancel: the destination inflow leg is excluded at the SQL level, so the
    // query restricts to amount_cents > 0.
    prime(
      [{ id: "cat-save", flow_role: "saving" }],
      [{ category_id: "cat-save", cents: 50_000 }],
    );
    await getWealthBuildingTotals("user-1", 1, env);
    const ledgerPrepare = (env.DB_LEDGER as unknown as { prepare: jest.Mock }).prepare;
    const sql = ledgerPrepare.mock.calls.at(-1)?.[0] as string;
    expect(sql).toContain("amount_cents > 0");
  });
});
