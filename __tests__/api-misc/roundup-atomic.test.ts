/**
 * api-misc #28 — round-up applies an ATOMIC in-SQL increment (mirroring
 * POST /api/goals/[goalId]/contribute) instead of writing a pre-read snapshot,
 * closing the stale-read lost-update TOCTOU. Covers both write paths:
 *   • POST /api/goals/[goalId]/roundup  (mobile REST)
 *   • dbApplyRoundupToGoal              (web Server-Action helper)
 *
 * The distinguishing assertion: the UPDATE increments `current_amount_cents + ?`
 * (never `current_amount_cents = <absolute>`) and RETURNING drives the returned
 * newTotal — so a value that differs from the naive pre-read sum proves the
 * atomic path is used.
 */

import { NextRequest } from "next/server";
import { createMockEnv, mockD1Database } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({ auth: { getUser: mockGetUser } }),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/celebrations", () => ({ celebrateGoalProgress: jest.fn().mockResolvedValue(undefined) }));

jest.mock("@/lib/household", () => ({
  getHouseholdKey: jest.fn().mockResolvedValue({ householdId: null }),
  sharedResourceWhere: (householdId: string | null, userId: string) =>
    householdId
      ? { sql: "household_id = ?", binds: [householdId] }
      : { sql: "user_id = ?",       binds: [userId] },
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GOAL   = "11111111-1111-4111-8111-111111111111";

describe("POST /api/goals/[goalId]/roundup — atomic increment", () => {
  const sqls: string[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    sqls.length = 0;
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });

    const stmt = env.DB_CORE._stmt;
    env.DB_CORE.prepare.mockImplementation((sql: string) => { sqls.push(sql); return stmt; });
    stmt.bind.mockReturnValue(stmt);
    // The pre-read goal snapshot.
    stmt.first.mockResolvedValue({
      id: GOAL, household_id: null,
      target_amount_cents: 100_00, current_amount_cents: 50_00,
      archived_at: null,
    });
  });

  function makeReq(body: unknown): NextRequest {
    return new NextRequest("http://localhost/api/goals/" + GOAL + "/roundup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body:    JSON.stringify(body),
    });
  }

  it("returns newTotal from the UPDATE...RETURNING, not the pre-read snapshot sum", async () => {
    // RETURNING reports 60_00 — different from the naive 50_00 + 5_00 = 55_00 a
    // stale-read snapshot would yield — proving the response reflects the atomic
    // post-update row (e.g. a concurrent round-up landed in between).
    env.DB_CORE.batch.mockResolvedValue([{}, { results: [{ current_amount_cents: 60_00 }] }]);
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 5_00 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ completed: false, newTotal: 60_00 });
  });

  it("the UPDATE increments current_amount_cents + ? and uses RETURNING (never an absolute set)", async () => {
    env.DB_CORE.batch.mockResolvedValue([{}, { results: [{ current_amount_cents: 55_00 }] }]);
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    await POST(makeReq({ amountCents: 5_00 }), { params: Promise.resolve({ goalId: GOAL }) });
    const update = sqls.find((s) => /UPDATE goals/.test(s))!;
    expect(update).toMatch(/current_amount_cents\s*=\s*MAX\(0,\s*MIN\(current_amount_cents\s*\+\s*\?/);
    expect(update).toMatch(/RETURNING current_amount_cents/);
    // Must NOT bind an absolute pre-computed total.
    expect(update).not.toMatch(/current_amount_cents\s*=\s*\?\s*,/);
  });

  it("falls back to the clamped pre-read total when RETURNING is unavailable", async () => {
    env.DB_CORE.batch.mockResolvedValue([{}, {}]); // no results row
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 5_00 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(await res.json()).toEqual({ completed: false, newTotal: 55_00 });
  });
});

describe("dbApplyRoundupToGoal — atomic increment", () => {
  function makeDb() {
    const db = mockD1Database();
    const sqls: string[] = [];
    db.prepare.mockImplementation((sql: string) => { sqls.push(sql); return db._stmt; });
    return { db, sqls };
  }

  it("returns newTotal from RETURNING (atomic), not the pre-read snapshot sum", async () => {
    const { dbApplyRoundupToGoal } = await import("@/lib/mutations/goals");
    const { db } = makeDb();
    db.batch.mockResolvedValue([{ success: true }, { results: [{ current_amount_cents: 70_00 }] }]);
    const goal = { id: GOAL, household_id: null, target_amount_cents: 100_00, current_amount_cents: 50_00 };
    const result = await dbApplyRoundupToGoal(db as never, USER_A, goal, 5_00);
    expect(result.newTotal).toBe(70_00); // from RETURNING, not 55_00
    expect(result.completed).toBe(false);
  });

  it("issues an atomic increment UPDATE with RETURNING", async () => {
    const { dbApplyRoundupToGoal } = await import("@/lib/mutations/goals");
    const { db, sqls } = makeDb();
    db.batch.mockResolvedValue([{ success: true }, { results: [{ current_amount_cents: 55_00 }] }]);
    const goal = { id: GOAL, household_id: null, target_amount_cents: 100_00, current_amount_cents: 50_00 };
    await dbApplyRoundupToGoal(db as never, USER_A, goal, 5_00);
    const update = sqls.find((s) => /UPDATE goals/.test(s))!;
    expect(update).toMatch(/current_amount_cents\s*=\s*MAX\(0,\s*MIN\(current_amount_cents\s*\+\s*\?/);
    expect(update).toMatch(/RETURNING current_amount_cents/);
  });

  it("falls back to the clamped pre-read total when RETURNING is unavailable", async () => {
    const { dbApplyRoundupToGoal } = await import("@/lib/mutations/goals");
    const { db } = makeDb();
    db.batch.mockResolvedValue([{ success: true }, { success: true }]); // no results
    const goal = { id: GOAL, household_id: null, target_amount_cents: 100_00, current_amount_cents: 98_00 };
    const result = await dbApplyRoundupToGoal(db as never, USER_A, goal, 5_00);
    expect(result.newTotal).toBe(100_00); // clamped to target
    expect(result.completed).toBe(true);
  });
});
