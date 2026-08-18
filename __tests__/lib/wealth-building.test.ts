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
/** Raw candidate outflow legs — the earmarked sum is direction-aware
 *  ([[lib/savings/earmarked]]) and needs the account + amount, not a pre-grouped
 *  per-category total. */
type Leg = { id: string; account_id: string; category_id: string; amount_cents: number; date: string };
type Acct = { id: string; type: string; subtype: string };

const CHECKING: Acct = { id: "acct-checking", type: "depository", subtype: "checking" };
const SAVINGS: Acct = { id: "acct-savings", type: "depository", subtype: "savings" };

const coreDb = env.DB_CORE as unknown as { prepare: jest.Mock };
const ledgerDb = env.DB_LEDGER as unknown as { prepare: jest.Mock };
const ledgerBinds: unknown[][] = [];
const ledgerSql: string[] = [];

function stmtFor(results: unknown[], sql: string, track: boolean) {
  const stmt: Record<string, unknown> = {
    bind: jest.fn((...args: unknown[]) => {
      if (track) ledgerBinds.push(args);
      return stmt;
    }),
    all: jest.fn().mockResolvedValue({ results, meta: {}, success: true }),
    first: jest.fn().mockResolvedValue(null),
    run: jest.fn().mockResolvedValue({ success: true, meta: { changes: 0 } }),
  };
  void sql;
  return stmt;
}

const coreRoutes: Array<[string, unknown[]]> = [];
const ledgerRoutes: Array<[string, unknown[]]> = [];

/** Prime the reads: categories + accounts on DB_CORE, candidate legs on the ledger. */
function prime(cats: Cat[], legs: Leg[], accounts: Acct[] = [CHECKING]) {
  coreRoutes.push(["FROM categories", cats], ["FROM accounts", accounts]);
  ledgerRoutes.push(["amount_cents > 0", legs]);
}

beforeEach(() => {
  jest.clearAllMocks();
  scopeUserIds = ["user-1"];
  coreRoutes.length = 0;
  ledgerRoutes.length = 0;
  ledgerBinds.length = 0;
  ledgerSql.length = 0;
  coreDb.prepare.mockImplementation((sql: string) =>
    stmtFor(coreRoutes.find(([frag]) => sql.includes(frag))?.[1] ?? [], sql, false),
  );
  ledgerDb.prepare.mockImplementation((sql: string) => {
    ledgerSql.push(sql);
    return stmtFor(ledgerRoutes.find(([frag]) => sql.includes(frag))?.[1] ?? [], sql, true);
  });
});

describe("getWealthBuildingTotals", () => {
  test("splits saving vs investing and sums the total", async () => {
    prime(
      [{ id: "cat-save", flow_role: "saving" }, { id: "cat-inv", flow_role: "investing" }],
      [
        { id: "t1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 40_000, date: "2000-01-02" },
        { id: "t2", account_id: "acct-checking", category_id: "cat-inv", amount_cents: 60_000, date: "2000-01-03" },
      ],
    );
    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 40_000, investingCents: 60_000, totalCents: 100_000 });
  });

  test("returns zeros (and never queries the ledger) when nothing is tagged or linked", async () => {
    prime([], [], []);
    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 0, investingCents: 0, totalCents: 0 });
    // No category IDs and no wealth accounts → neither ledger path runs.
    expect(ledgerDb.prepare).not.toHaveBeenCalled();
  });

  test("ignores ledger rows for an untagged category id (defensive)", async () => {
    prime(
      [{ id: "cat-save", flow_role: "saving" }],
      [
        { id: "t1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 25_000, date: "2000-01-02" },
        { id: "t2", account_id: "acct-checking", category_id: "cat-unknown", amount_cents: 99_000, date: "2000-01-03" },
      ],
    );
    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 25_000, investingCents: 0, totalCents: 25_000 });
  });

  test("only-investing tagged category yields a saving of 0", async () => {
    prime(
      [{ id: "cat-inv", flow_role: "investing" }],
      [{ id: "t1", account_id: "acct-checking", category_id: "cat-inv", amount_cents: 12_345, date: "2000-01-02" }],
    );
    const r = await getWealthBuildingTotals("user-1", 3, env);
    expect(r).toEqual({ savingCents: 0, investingCents: 12_345, totalCents: 12_345 });
  });

  test("a withdrawal out of a linked savings account is not credited as saving", async () => {
    prime(
      [{ id: "cat-save", flow_role: "saving" }],
      [{ id: "t-wd", account_id: "acct-savings", category_id: "cat-save", amount_cents: 150_000, date: "2000-01-16" }],
      [CHECKING, SAVINGS],
    );
    // Its counterpart lands in checking → money leaving savings.
    ledgerRoutes.push(["amount_cents IN (", [
      { id: "t-wd-in", account_id: "acct-checking", category_id: null, amount_cents: -150_000, date: "2000-01-16" },
    ]]);

    const r = await getWealthBuildingTotals("user-1", 1, env);
    expect(r).toEqual({ savingCents: 0, investingCents: 0, totalCents: 0 });
  });

  describe("calendar-month window", () => {
    // The card is labeled "This Month" — the cutoff must be the first of the
    // current UTC calendar month, NOT a rolling 30-day lookback (the pre-
    // 2026-07-13 behavior, which showed mid-June transfers into mid-July).
    afterEach(() => jest.useRealTimers());

    test("monthsBack=1 cuts off at the first of the current UTC month", async () => {
      jest.useFakeTimers({ now: new Date("2026-07-13T12:00:00Z") });
      prime([{ id: "cat-save", flow_role: "saving" }], []);
      await getWealthBuildingTotals("user-1", 1, env);
      expect(ledgerBinds.flat()).toContain("2026-07-01");
    });

    test("monthsBack=3 spans the current month plus two whole prior months, across a year boundary", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-05T12:00:00Z") });
      prime([{ id: "cat-save", flow_role: "saving" }], []);
      await getWealthBuildingTotals("user-1", 3, env);
      expect(ledgerBinds.flat()).toContain("2025-11-01");
    });
  });

  test("the ledger sum counts only the funding outflow leg (amount_cents > 0)", async () => {
    // Both legs of a fully-connected transfer tagged with the same category must
    // not cancel: the destination inflow leg is excluded at the SQL level, so the
    // query restricts to amount_cents > 0.
    prime(
      [{ id: "cat-save", flow_role: "saving" }],
      [{ id: "t1", account_id: "acct-checking", category_id: "cat-save", amount_cents: 50_000, date: "2000-01-02" }],
    );
    await getWealthBuildingTotals("user-1", 1, env);
    expect(ledgerSql.some((s) => s.includes("amount_cents > 0"))).toBe(true);
  });
});
