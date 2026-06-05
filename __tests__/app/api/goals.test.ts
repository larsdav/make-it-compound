/**
 * GET /api/goals  — list active goals
 * POST /api/goals — create a goal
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
  auditAction:   jest.fn().mockResolvedValue(undefined),
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/analytics/track", () => ({
  track: jest.fn(),
}));

// Import once — resetModules breaks mock wiring on dynamic imports
import { GET, POST } from "@/app/api/goals/route";

const USER_A    = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GOAL_ID_1 = "g1111111-1111-4111-8111-111111111111";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });

  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
  stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_CORE.withSession.mockReturnValue({
    prepare: env.DB_CORE.prepare,
    batch:   env.DB_CORE.batch,
    getBookmark: jest.fn().mockReturnValue(null),
  });
});

// ── GET /api/goals ────────────────────────────────────────────────────────────

describe("GET /api/goals", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns an empty goals array when the user has no goals", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { goals: unknown[] };
    expect(body.goals).toEqual([]);
  });

  it("returns goal with correct shape including percentComplete", async () => {
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({
        success: true, meta: {},
        results: [{
          id:                     GOAL_ID_1,
          name:                   "Emergency Fund",
          type:                   "emergency_fund",
          emoji:                  "🏦",
          color:                  "#4CAF50",
          target_amount_cents:    1_000_000,
          current_amount_cents:   250_000,
          target_date:            "2027-01-01",
          is_family_visible:      0,
          status:                 "active",
          created_at:             "2026-01-01T00:00:00Z",
          account_id:             null,
          starting_balance_cents: null,
          account_balance_cents:  null,
        }],
      })
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] }); // pace

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as { goals: Array<{ id: string; percentComplete: number; currentAmount: number }> };
    expect(body.goals).toHaveLength(1);
    const g = body.goals[0]!;
    expect(g.id).toBe(GOAL_ID_1);
    expect(g.percentComplete).toBe(25); // 250_000 / 1_000_000 = 25%
    expect(g.currentAmount).toBe(250_000);
  });

  it("caps percentComplete at 100 even when currentAmount exceeds target", async () => {
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({
        success: true, meta: {},
        results: [{
          id:                     GOAL_ID_1,
          name:                   "Vacation",
          type:                   "savings",
          emoji:                  null,
          color:                  "#FF5722",
          target_amount_cents:    50_000,
          current_amount_cents:   75_000, // over-funded
          target_date:            null,
          is_family_visible:      0,
          status:                 "active",
          created_at:             "2026-01-01T00:00:00Z",
          account_id:             null,
          starting_balance_cents: null,
          account_balance_cents:  null,
        }],
      })
      .mockResolvedValueOnce({ success: true, meta: {}, results: [] });

    const res = await GET();
    const body = await res.json() as { goals: Array<{ percentComplete: number }> };
    expect(body.goals[0]!.percentComplete).toBe(100);
  });
});

// ── POST /api/goals ───────────────────────────────────────────────────────────

describe("POST /api/goals", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST(new NextRequest("http://localhost/api/goals", {
      method: "POST",
      body: JSON.stringify({ title: "Test" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(401);
  });

  it("400 when required fields are missing", async () => {
    const res = await POST(new NextRequest("http://localhost/api/goals", {
      method: "POST",
      body: JSON.stringify({ title: "No Type Goal" }), // missing type, color, targetAmount
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body).toHaveProperty("error");
  });

  it("400 when body is not valid JSON", async () => {
    const res = await POST(new NextRequest("http://localhost/api/goals", {
      method: "POST",
      body: "not-json",
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
  });

  it("201 and returns id on valid creation", async () => {
    const res = await POST(new NextRequest("http://localhost/api/goals", {
      method: "POST",
      body: JSON.stringify({
        title:           "Emergency Fund",
        type:            "emergency_fund",
        color:           "#4CAF50",
        targetAmount:    1_000_000,
        isFamilyVisible: false,
      }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string };
    expect(typeof body.id).toBe("string");
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("created goal INSERT binds USER_A as user_id", async () => {
    await POST(new NextRequest("http://localhost/api/goals", {
      method: "POST",
      body: JSON.stringify({
        title:           "House Down Payment",
        type:            "savings",
        color:           "#2196F3",
        targetAmount:    5_000_000,
        isFamilyVisible: true,
      }),
      headers: { "Content-Type": "application/json" },
    }));
    const insertCalls = (env.DB_CORE.prepare as jest.Mock).mock.calls
      .map(([sql]: [string]) => sql)
      .filter((sql: string) => sql.includes("INSERT INTO goals"));
    expect(insertCalls.length).toBeGreaterThan(0);
    // USER_A must be in the bind args for the INSERT
    const allBindArgs = (env.DB_CORE._stmt.bind as jest.Mock).mock.calls.flat();
    expect(allBindArgs).toContain(USER_A);
  });
});
