/**
 * lib/budget/threshold-alerts.ts — split shares must count toward envelope
 * threshold alerts. A category pushed to/over its envelope purely by split
 * spend must still fire (specs/budgets-goals-debts.md: the three surfaces —
 * budget page, GET /api/budget, threshold alerts — must never diverge).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const notifyMock = jest.fn().mockResolvedValue(true);
jest.mock("@/lib/notifications", () => ({
  notify: (...args: unknown[]) => notifyMock(...args),
}));

const getNotificationPrefsMock = jest.fn();
jest.mock("@/lib/notification-prefs", () => ({
  getNotificationPrefs: (...args: unknown[]) => getNotificationPrefsMock(...args),
}));

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: () => env.DB_CORE,
}));

const getHouseholdReadScopeMock = jest.fn();
const getHouseholdKeyMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: (...args: unknown[]) => getHouseholdReadScopeMock(...args),
  getHouseholdKey:       (...args: unknown[]) => getHouseholdKeyMock(...args),
  sharedResourceWhere:   jest.requireActual("@/lib/household").sharedResourceWhere,
  householdScopeSql:     jest.requireActual("@/lib/household").householdScopeSql,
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

// Non-PYF path: method context resolves to null so envelope alerts run.
jest.mock("@/lib/budget-methods/page-context", () => ({
  getMethodPageContext: jest.fn().mockResolvedValue(null),
  framedMethod: jest.fn().mockReturnValue(null),
}));
jest.mock("@/lib/budget-methods/pay-yourself-first/setup", () => ({
  computePayYourselfFirstActivityForUsers: jest.fn(),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_1  = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

type SqlCall = { sql: string; bindings: unknown[] };
const calls: SqlCall[] = [];

/** direct spend rows returned for the "FROM transactions" branch. */
let directSpend: Array<{ category_id: string | null; amount_cents: number }> = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  directSpend = [{ category_id: CAT_1, amount_cents: 20_000 }];

  getNotificationPrefsMock.mockResolvedValue({
    inappBudgetAlertsEnabled: true,
    budgetAlertThresholdPct: 90,
  });
  getHouseholdReadScopeMock.mockResolvedValue({
    userIds: [USER_A], isShared: false, ownerId: null, householdId: null,
  });
  getHouseholdKeyMock.mockResolvedValue({ householdId: null });
  getCashflowExcludedMock.mockResolvedValue([]);
  getCategoriesForScopeMock.mockResolvedValue([
    { id: CAT_1, is_income: false, name: "Groceries", icon: "🛒" },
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
  stmt.all.mockImplementation(() => {
    const last = calls[calls.length - 1];
    if (last?.sql.includes("FROM budgets")) {
      return Promise.resolve({
        success: true, meta: {},
        results: [{ category_id: CAT_1, amount_cents: 30_000, rollover_cents: 0 }],
      });
    }
    if (last?.sql.includes("FROM transactions")) {
      return Promise.resolve({ success: true, meta: {}, results: directSpend });
    }
    return Promise.resolve({ success: true, meta: {}, results: [] });
  });
  // maybeCoachNudge (fires after an "over" alert) reads .first() on DB_CORE
  // (coach_connections) and DB_NOTIFS (counts) — default null keeps it a no-op.
});

describe("checkBudgetThresholds split-share folding", () => {
  it("fires an over alert when split shares push a category past its envelope", async () => {
    // direct 20_000 (under the 90% warn line of a 30_000 envelope) + a 15_000
    // split share → 35_000, strictly over. Without folding splits, no alert.
    loadSplitsInRangeMock.mockResolvedValue([
      { category_id: CAT_1, amount_cents: 15_000, date: "2026-05-10" },
    ]);

    const { checkBudgetThresholds } = await import("@/lib/budget/threshold-alerts");
    await checkBudgetThresholds(USER_A, env as never);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = notifyMock.mock.calls[0]![0] as {
      type: string;
      metadata: { spentCents: number; limitCents: number };
    };
    expect(payload.type).toBe("budget_threshold_over");
    expect(payload.metadata.spentCents).toBe(35_000);
    expect(payload.metadata.limitCents).toBe(30_000);
  });

  it("does not alert on direct spend alone below the warning line (control)", async () => {
    // direct 20_000 / 30_000 = 67% < 90% and no split shares → no alert. This
    // isolates the split share as the thing that trips the over alert above.
    loadSplitsInRangeMock.mockResolvedValue([]);

    const { checkBudgetThresholds } = await import("@/lib/budget/threshold-alerts");
    await checkBudgetThresholds(USER_A, env as never);

    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("ignores transfer-category split shares (never inflate a real category)", async () => {
    const CAT_XFER = "cccccccc-cccc-4ccc-8ccc-cccccccc0xfr";
    getCashflowExcludedMock.mockResolvedValue([CAT_XFER]);
    // A large transfer-category split must be dropped; CAT_1 stays at 20_000
    // (direct) + 5_000 (its own share) = 25_000, still under 30_000 → no over.
    loadSplitsInRangeMock.mockResolvedValue([
      { category_id: CAT_1,    amount_cents: 5_000,  date: "2026-05-10" },
      { category_id: CAT_XFER, amount_cents: 50_000, date: "2026-05-11" },
    ]);

    const { checkBudgetThresholds } = await import("@/lib/budget/threshold-alerts");
    await checkBudgetThresholds(USER_A, env as never);

    // 25_000 / 30_000 = 83% < 90% warn line → no alert at all.
    expect(notifyMock).not.toHaveBeenCalled();
  });
});
