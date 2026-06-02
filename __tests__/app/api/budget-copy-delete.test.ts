/**
 * POST   /api/budget/copy-last-month
 * DELETE /api/budget/[id]
 *
 * Mobile parity for copyLastMonthBudget + deleteBudget Server Actions.
 *
 *   1. 401/400 gates
 *   2. copy: 404 + code "no_previous" when last month is empty
 *   3. copy: previous month is computed correctly (May → April)
 *   4. copy: upsert batch runs once per source row
 *   5. delete: scoped by (id, householdId|userId)
 *   6. delete: 404 + anomaly when WHERE matches nothing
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

const householdMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey: (...args: unknown[]) => householdMock(...args),
  sharedResourceWhere: (householdId: string | null, userId: string) =>
    householdId
      ? { sql: "household_id = ?", binds: [householdId] }
      : { sql: "user_id = ?",       binds: [userId] },
}));

const anomalyMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: (...args: unknown[]) => anomalyMock(...args),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BUDG   = "11111111-1111-4111-8111-111111111111";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  householdMock.mockResolvedValue({ householdId: null });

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
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  env.DB_CORE.batch.mockResolvedValue([]);
});

// ── POST /api/budget/copy-last-month ─────────────────────────────────────

describe("POST /api/budget/copy-last-month", () => {
  function req(body: unknown) {
    return new NextRequest("http://localhost/api/budget/copy-last-month", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body:    JSON.stringify(body),
    });
  }

  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/budget/copy-last-month/route");
    expect((await POST(req({ month: "2026-05-01" }))).status).toBe(401);
  });

  it("400 on malformed month", async () => {
    const { POST } = await import("@/app/api/budget/copy-last-month/route");
    expect((await POST(req({ month: "May 2026" }))).status).toBe(400);
  });

  it("404 no_previous when last month had no rows", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
    const { POST } = await import("@/app/api/budget/copy-last-month/route");
    const res = await POST(req({ month: "2026-05-01" }));
    expect(res.status).toBe(404);
    expect((await res.json() as Record<string, unknown>).code).toBe("no_previous");
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
  });

  it("computes the previous month correctly (May → April)", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [{ category_id: "c1", amount_cents: 1000 }],
      meta: {}, success: true,
    });
    const { POST } = await import("@/app/api/budget/copy-last-month/route");
    const res = await POST(req({ month: "2026-05-01" }));
    expect(res.status).toBe(200);
    expect(await res.json() as Record<string, unknown>).toEqual({
      sourceMonth: "2026-04-01",
      destMonth:   "2026-05-01",
      copied:      1,
    });
    // First SELECT binds (user_id, prevMonth) — solo scope
    expect(calls[0]!.bindings).toEqual([USER_A, "2026-04-01"]);
  });

  it("handles year rollover (January → previous December)", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [{ category_id: "c1", amount_cents: 500 }],
      meta: {}, success: true,
    });
    const { POST } = await import("@/app/api/budget/copy-last-month/route");
    const res = await POST(req({ month: "2026-01-01" }));
    expect(res.status).toBe(200);
    expect((await res.json() as Record<string, unknown>).sourceMonth).toBe("2025-12-01");
  });

  it("batches one upsert per previous-month row", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { category_id: "c1", amount_cents: 1000 },
        { category_id: "c2", amount_cents: 2000 },
        { category_id: "c3", amount_cents: 3000 },
      ],
      meta: {}, success: true,
    });
    const { POST } = await import("@/app/api/budget/copy-last-month/route");
    const res = await POST(req({ month: "2026-05-01" }));
    expect(res.status).toBe(200);
    expect((await res.json() as Record<string, unknown>).copied).toBe(3);
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    // The batch arg should be an array of 3 prepared statements.
    expect((env.DB_CORE.batch as jest.Mock).mock.calls[0][0]).toHaveLength(3);
  });
});

// ── DELETE /api/budget/[id] ──────────────────────────────────────────────

describe("DELETE /api/budget/[id]", () => {
  function req() {
    return new NextRequest("http://localhost/api/budget/" + BUDG, { method: "DELETE" });
  }

  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { DELETE } = await import("@/app/api/budget/[id]/route");
    expect((await DELETE(req(), { params: Promise.resolve({ id: BUDG }) })).status).toBe(401);
  });

  it("400 on bad uuid", async () => {
    const { DELETE } = await import("@/app/api/budget/[id]/route");
    expect((await DELETE(req(), { params: Promise.resolve({ id: "bad" }) })).status).toBe(400);
  });

  it("scopes DELETE by id + user_id for solo users", async () => {
    const { DELETE } = await import("@/app/api/budget/[id]/route");
    const res = await DELETE(req(), { params: Promise.resolve({ id: BUDG }) });
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/DELETE FROM budgets WHERE id = \? AND user_id = \?/);
    expect(calls[0]!.bindings).toEqual([BUDG, USER_A]);
  });

  it("scopes DELETE by id + household_id when user has one", async () => {
    householdMock.mockResolvedValue({ householdId: "hh-1" });
    const { DELETE } = await import("@/app/api/budget/[id]/route");
    await DELETE(req(), { params: Promise.resolve({ id: BUDG }) });
    expect(calls[0]!.sql).toMatch(/household_id = \?/);
    expect(calls[0]!.bindings).toEqual([BUDG, "hh-1"]);
  });

  it("404 + anomaly on no-match", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { DELETE } = await import("@/app/api/budget/[id]/route");
    const res = await DELETE(req(), { params: Promise.resolve({ id: BUDG }) });
    expect(res.status).toBe(404);
    expect(anomalyMock).toHaveBeenCalledWith(expect.objectContaining({
      requestingUserId: USER_A,
      targetResourceId: BUDG,
      resourceType:     "budget",
    }));
  });
});
