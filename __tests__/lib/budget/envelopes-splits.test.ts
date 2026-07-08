/**
 * lib/budget/envelopes.ts — getBudgetEnvelopes split-share folding.
 *
 * A split parent's category_id is NULLed and its per-category amounts live in
 * transaction_splits, so the direct spend sum misses them. getBudgetEnvelopes
 * (GET /api/budget + the coach client read-only mirror) must fold split shares
 * into spentCents / previousMonthSpentCents exactly like the web budget page,
 * or the three surfaces diverge (specs/budgets-goals-debts.md).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const getHouseholdKeyMock = jest.fn();
const getHouseholdReadScopeMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey:       (...args: unknown[]) => getHouseholdKeyMock(...args),
  getHouseholdReadScope: (...args: unknown[]) => getHouseholdReadScopeMock(...args),
  sharedResourceWhere:   jest.requireActual("@/lib/household").sharedResourceWhere,
  householdScopeSql:     jest.requireActual("@/lib/household").householdScopeSql,
}));

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: () => env.DB_CORE,
}));

const getCashflowExcludedMock = jest.fn();
jest.mock("@/lib/categories/system", () => ({
  getCashflowExcludedCategoryIdsForUsers: (...args: unknown[]) => getCashflowExcludedMock(...args),
  budgetSpendExclusionClause: jest.requireActual("@/lib/categories/system").budgetSpendExclusionClause,
}));

const getCategoriesForScopeMock = jest.fn();
jest.mock("@/lib/categories-cache", () => ({
  getCategoriesForScope: (...args: unknown[]) => getCategoriesForScopeMock(...args),
}));

const loadSplitsInRangeMock = jest.fn();
jest.mock("@/lib/transactions/splits", () => ({
  loadSplitsInRange: (...args: unknown[]) => loadSplitsInRangeMock(...args),
}));

const USER_A       = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_1        = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const CAT_INCOME   = "cccccccc-cccc-4ccc-8ccc-ccccccccc0in";
const CAT_XFER     = "cccccccc-cccc-4ccc-8ccc-cccccccc0xfr";

type SqlCall = { sql: string; bindings: unknown[] };
const calls: SqlCall[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  getHouseholdKeyMock.mockResolvedValue({ householdId: null });
  getHouseholdReadScopeMock.mockResolvedValue({
    userIds: [USER_A], isShared: false, ownerId: null, householdId: null,
  });
  getCashflowExcludedMock.mockResolvedValue([]);
  getCategoriesForScopeMock.mockResolvedValue([
    { id: CAT_1,      is_income: false, name: "Groceries" },
    { id: CAT_INCOME, is_income: true,  name: "Salary" },
    { id: CAT_XFER,   is_income: false, name: "Transfer" },
  ]);
  loadSplitsInRangeMock.mockResolvedValue([]);

  const stmt = env.DB_CORE._stmt;
  let lastCall: SqlCall = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push({ ...lastCall });
    return stmt;
  });
  // The budgets read (DB_CORE) and both spend reads (ledger → DB_CORE) all run
  // through the same mocked stmt — branch on the last-prepared SQL. Both the
  // current AND previous spend windows use identical SQL, so they return the
  // same direct rows (matching the __tests__/app/api/budget.test.ts convention).
  stmt.all.mockImplementation(() => {
    const last = calls[calls.length - 1];
    if (last?.sql.includes("FROM budgets")) {
      return Promise.resolve({
        success: true, meta: {},
        results: [
          { id: "b1", category_id: CAT_1, month: "2026-05-01", amount_cents: 50_000, rollover: 0, rollover_cents: 0 },
        ],
      });
    }
    if (last?.sql.includes("FROM transactions")) {
      return Promise.resolve({
        success: true, meta: {},
        results: [{ category_id: CAT_1, amount_cents: 10_000 }],
      });
    }
    return Promise.resolve({ success: true, meta: {}, results: [] });
  });
});

describe("getBudgetEnvelopes split-share folding", () => {
  it("adds current + previous month split shares into spend (never diverges from the page)", async () => {
    loadSplitsInRangeMock.mockImplementation((_env: unknown, _ids: unknown, from: string) =>
      from === "2026-05-01"
        ? Promise.resolve([{ category_id: CAT_1, amount_cents: 6_000, date: "2026-05-10" }])
        : Promise.resolve([{ category_id: CAT_1, amount_cents: 4_000, date: "2026-04-10" }]),
    );

    const { getBudgetEnvelopes } = await import("@/lib/budget/envelopes");
    const body = await getBudgetEnvelopes(USER_A, "2026-05-01");
    const row = body.budgets.find((b) => b.categoryId === CAT_1)!;

    // direct 10_000 + current-month split share 6_000
    expect(row.spentCents).toBe(16_000);
    // direct 10_000 (same rows returned for both windows) + prev-month split 4_000
    expect(row.previousMonthSpentCents).toBe(14_000);
  });

  it("skips transfer-category and income-category split shares", async () => {
    getCashflowExcludedMock.mockResolvedValue([CAT_XFER]);
    loadSplitsInRangeMock.mockImplementation((_env: unknown, _ids: unknown, from: string) =>
      from === "2026-05-01"
        ? Promise.resolve([
            { category_id: CAT_1,      amount_cents: 6_000, date: "2026-05-10" },
            { category_id: CAT_XFER,   amount_cents: 9_999, date: "2026-05-11" }, // transfer → skipped
            { category_id: CAT_INCOME, amount_cents: 8_888, date: "2026-05-12" }, // income → skipped
          ])
        : Promise.resolve([]),
    );

    const { getBudgetEnvelopes } = await import("@/lib/budget/envelopes");
    const body = await getBudgetEnvelopes(USER_A, "2026-05-01");
    const row = body.budgets.find((b) => b.categoryId === CAT_1)!;

    // only the CAT_1 share folds in: direct 10_000 + 6_000
    expect(row.spentCents).toBe(16_000);
  });

  it("floors a category at 0 even if splits are absent (regression guard)", async () => {
    loadSplitsInRangeMock.mockResolvedValue([]);
    const { getBudgetEnvelopes } = await import("@/lib/budget/envelopes");
    const body = await getBudgetEnvelopes(USER_A, "2026-05-01");
    const row = body.budgets.find((b) => b.categoryId === CAT_1)!;
    expect(row.spentCents).toBe(10_000);
  });
});
