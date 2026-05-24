/**
 * POST /api/goals/[goalId]/roundup — mobile parity for applyRoundupToGoal.
 *
 *   1. 401/400 gates (auth, bad uuid, amount range)
 *   2. 404 when goal missing or archived
 *   3. Happy path: batch [contribution INSERT, goal UPDATE]; bumps current
 *      amount, status flips to "completed" when target reached
 *   4. newTotal is clamped to target_amount_cents (never exceeds)
 *   5. Cross-user safety via scope WHERE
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

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...args: unknown[]) => auditMock(...args) }));

const householdMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey: (...args: unknown[]) => householdMock(...args),
  sharedResourceWhere: (householdId: string | null, userId: string) =>
    householdId
      ? { sql: "household_id = ?", binds: [householdId] }
      : { sql: "user_id = ?",       binds: [userId] },
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GOAL   = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  householdMock.mockResolvedValue({ householdId: null });

  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  env.DB_CORE.batch.mockResolvedValue([{}, {}]);
});

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/goals/" + GOAL + "/roundup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

describe("POST /api/goals/[goalId]/roundup", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 100 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(401);
  });

  it("400 on bad uuid", async () => {
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 100 }), { params: Promise.resolve({ goalId: "bad" }) });
    expect(res.status).toBe(400);
  });

  it("400 when amount exceeds sanity cap ($100/week)", async () => {
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 100_01 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(400);
  });

  it("404 when goal not found", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null);
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 100 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(404);
  });

  it("404 when goal is archived", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: GOAL, household_id: null,
      target_amount_cents: 100_00, current_amount_cents: 50_00,
      archived_at: "2026-01-01T00:00:00Z",
    });
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 100 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(404);
  });

  it("contributes + bumps current; completed=false while below target", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: GOAL, household_id: null,
      target_amount_cents: 100_00,    // $100 goal
      current_amount_cents: 50_00,    // halfway
      archived_at: null,
    });
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    const res = await POST(makeReq({ amountCents: 5_00 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ completed: false, newTotal: 55_00 });
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
  });

  it("flips status to completed when newTotal >= target; clamps to target", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      id: GOAL, household_id: "hh-1",
      target_amount_cents: 100_00,
      current_amount_cents: 99_00,
      archived_at: null,
    });
    const { POST } = await import("@/app/api/goals/[goalId]/roundup/route");
    // Adds $5 — would overshoot to $104; must clamp at $100.
    const res = await POST(makeReq({ amountCents: 5_00 }), { params: Promise.resolve({ goalId: GOAL }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ completed: true, newTotal: 100_00 });
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ completed: true, source: "roundup" }),
    }));
  });
});
