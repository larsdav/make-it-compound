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

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT_1  = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  env.DB_CORE.batch.mockResolvedValue([{ success: true }]);
});

describe("GET /api/budget", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/budget/route");
    const res = await GET(new NextRequest("http://localhost/api/budget"));
    expect(res.status).toBe(401);
  });

  it("returns budgets for the requested month", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ category_id: CAT_1, month: "2026-05-01", amount_cents: 50_000 }],
    });
    const { GET } = await import("@/app/api/budget/route");
    const res = await GET(new NextRequest("http://localhost/api/budget?month=2026-05-01"));
    expect(res.status).toBe(200);
    const body = await res.json() as { month: string; budgets: Array<{ categoryId: string }> };
    expect(body.month).toBe("2026-05-01");
    expect(body.budgets[0]!.categoryId).toBe(CAT_1);
  });

  it("400 on bad month format", async () => {
    const { GET } = await import("@/app/api/budget/route");
    const res = await GET(new NextRequest("http://localhost/api/budget?month=2026-05"));
    expect(res.status).toBe(400);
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
    // Every prepared statement in the batch is bound with USER_A as the
    // second positional arg (after the generated id).
    for (const callArgs of env.DB_CORE._stmt.bind.mock.calls) {
      expect(callArgs).toContain(USER_A);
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
