/**
 * GET / PUT /api/budget
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

const getHouseholdKeyMock = jest.fn();
const getHouseholdReadScopeMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey:       (...args: unknown[]) => getHouseholdKeyMock(...args),
  getHouseholdReadScope: (...args: unknown[]) => getHouseholdReadScopeMock(...args),
  sharedResourceWhere:   jest.requireActual("@/lib/household").sharedResourceWhere,
  householdScopeSql:     jest.requireActual("@/lib/household").householdScopeSql,
}));

// GET's spentCents computation reads the ledger + categories cache.
jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: () => env.DB_CORE,
}));
jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds:  jest.fn().mockResolvedValue([]),
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
  transferExclusionClause: jest.requireActual("@/lib/categories/system").transferExclusionClause,
  budgetSpendExclusionClause: jest.requireActual("@/lib/categories/system").budgetSpendExclusionClause,
}));
jest.mock("@/lib/categories-cache", () => ({
  getCategoriesForScope: jest.fn().mockResolvedValue([]),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HH     = "hhhhhhhh-hhhh-4hhh-8hhh-hhhhhhhhhhhh";
const CAT_1  = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

type SqlCall = { sql: string; bindings: unknown[] };
const calls: SqlCall[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
  calls.length = 0;
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  getHouseholdKeyMock.mockResolvedValue({ householdId: null });
  getHouseholdReadScopeMock.mockResolvedValue({
    userIds: [USER_A], isShared: false, ownerId: null, householdId: null,
  });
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
  stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
  // Category ownership check in PUT uses .first() — return a count that matches
  // the unique category IDs so the ownership check passes.
  stmt.first.mockImplementation(() => {
    const sql = lastCall.sql ?? "";
    if (sql.includes("COUNT(*) AS cnt") && sql.includes("FROM categories")) {
      // count = number of unique ids in the IN(...) clause = items before the 2 trailing binds
      const idCount = (lastCall.bindings.length ?? 2) - 2;
      return Promise.resolve({ cnt: Math.max(1, idCount) });
    }
    return Promise.resolve(null);
  });
  env.DB_CORE.batch.mockResolvedValue([{ success: true }]);
});

describe("GET /api/budget", () => {
  it("401 unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { GET } = await import("@/app/api/budget/route");
    const res = await GET(new NextRequest("http://localhost/api/budget"));
    expect(res.status).toBe(401);
  });

  it("returns budgets for the requested month with spend + rollover", async () => {
    env.DB_CORE._stmt.all.mockImplementation((..._args: unknown[]) => {
      // Both the budgets read and the ledger spend read run through the same
      // mocked stmt — branch on the last-prepared SQL.
      const last = calls[calls.length - 1];
      if (last?.sql.includes("FROM transactions")) {
        return Promise.resolve({
          success: true, meta: {},
          results: [
            { category_id: CAT_1, amount_cents: 12_000 },
            { category_id: CAT_1, amount_cents: -2_000 }, // refund nets out
          ],
        });
      }
      return Promise.resolve({
        success: true, meta: {},
        results: [{ category_id: CAT_1, month: "2026-05-01", amount_cents: 50_000, rollover_cents: 1_000 }],
      });
    });
    const { GET } = await import("@/app/api/budget/route");
    const res = await GET(new NextRequest("http://localhost/api/budget?month=2026-05-01"));
    expect(res.status).toBe(200);
    const body = await res.json() as {
      month: string;
      budgets: Array<{ categoryId: string; amountCents: number; rolloverCents: number; spentCents: number; previousMonthSpentCents: number }>;
    };
    expect(body.month).toBe("2026-05-01");
    expect(body.budgets[0]!.categoryId).toBe(CAT_1);
    expect(body.budgets[0]!.rolloverCents).toBe(1_000);
    expect(body.budgets[0]!.spentCents).toBe(10_000);
    // The mocked stmt returns the same transaction rows for the current AND
    // previous-month spend windows, so the prev-month figure nets the same.
    expect(body.budgets[0]!.previousMonthSpentCents).toBe(10_000);
  });

  it("400 on bad month format", async () => {
    const { GET } = await import("@/app/api/budget/route");
    const res = await GET(new NextRequest("http://localhost/api/budget?month=2026-05"));
    expect(res.status).toBe(400);
  });

  it("solo user: query uses user_id = ? scope", async () => {
    getHouseholdKeyMock.mockResolvedValue({ householdId: null });
    const { GET } = await import("@/app/api/budget/route");
    await GET(new NextRequest("http://localhost/api/budget?month=2026-05-01"));
    const budgetCall = calls.find((c) => c.sql.includes("FROM budgets"));
    expect(budgetCall).toBeDefined();
    expect(budgetCall!.sql).toContain("user_id = ?");
    expect(budgetCall!.sql).not.toContain("household_id");
    expect(budgetCall!.bindings).toContain(USER_A);
  });

  it("household user: query uses household_id scope and includes household_id bind", async () => {
    getHouseholdKeyMock.mockResolvedValue({ householdId: HH });
    const { GET } = await import("@/app/api/budget/route");
    await GET(new NextRequest("http://localhost/api/budget?month=2026-05-01"));
    const budgetCall = calls.find((c) => c.sql.includes("FROM budgets"));
    expect(budgetCall).toBeDefined();
    expect(budgetCall!.sql).toContain("household_id = ?");
    expect(budgetCall!.bindings).toContain(HH);
    expect(budgetCall!.bindings).toContain(USER_A);
  });
});

describe("PUT /api/budget", () => {
  it("upsert batch binds USER_A on every row", async () => {
    const { PUT } = await import("@/app/api/budget/route");
    const res = await PUT(new NextRequest("http://localhost/api/budget", {
      method: "PUT",
      body: JSON.stringify({
        items: [
          { categoryId: CAT_1, month: "2026-05-01", amountCents: 50_000 },
          { categoryId: CAT_1, month: "2026-06-01", amountCents: 60_000 },
        ],
      }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(200);
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    for (const call of calls) {
      expect(call.bindings).toContain(USER_A);
    }
  });

  it("400 on missing items array", async () => {
    const { PUT } = await import("@/app/api/budget/route");
    const res = await PUT(new NextRequest("http://localhost/api/budget", {
      method: "PUT", body: JSON.stringify({}),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
  });
});
