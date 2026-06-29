/**
 * GET /api/debts must be HOUSEHOLD-scoped — the list shows both spouses' debts,
 * matching the web goals page + GET /api/debts/[id]. Regression guard for the
 * 2026-06-29 bug where the route queried `WHERE d.user_id = ?` (caller only),
 * so the mobile debt panel + net worth showed half the household's debt.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HH     = "11111111-1111-4111-8111-111111111111";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  // Seed the household scope cache → 2-person household, no DB round-trip.
  env.KV_CACHE.get.mockResolvedValue(
    JSON.stringify({ userIds: [USER_A, USER_B], isShared: true, ownerId: USER_A, householdId: HH }),
  );

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
});

describe("GET /api/debts household scope", () => {
  it("scopes the debt list to the whole household, not just the caller", async () => {
    const { GET } = await import("@/app/api/debts/route");
    const res = await GET();
    expect(res.status).toBe(200);

    const debtsQuery = calls.find((c) => /FROM debts/.test(c.sql));
    expect(debtsQuery).toBeDefined();
    // Shared-resource clause (household_id OR legacy solo user_id), NOT a bare
    // `d.user_id = ?`. The household id AND the caller id are both bound.
    expect(debtsQuery!.sql).toMatch(/d\.household_id/);
    expect(debtsQuery!.bindings).toContain(HH);
    expect(debtsQuery!.bindings).toContain(USER_A);
  });
});
