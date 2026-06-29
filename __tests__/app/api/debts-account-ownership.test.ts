/**
 * /api/debts — account_id ownership enforcement
 *
 * The interest page's "Set APR" affordance posts a debt linked to an
 * `accountId`. The server MUST verify the account belongs to the calling
 * user; otherwise a caller could attach their debt row to a stranger's
 * accounts.id and effectively "claim" it.
 *
 * These tests exercise the ownership pre-flight added to both POST and
 * PATCH handlers.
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

const USER_A      = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_OK  = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_BAD = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const DEBT_ID     = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  // Debts are household-scoped (POST stamps household_id; PATCH/DELETE scope to
  // the household). Seed the scope cache as a SOLO user so `getHouseholdKey`
  // is a KV hit and never issues its own `.first()` — these tests assert the
  // ONLY `.first()` is the account-ownership pre-flight.
  env.KV_CACHE.get.mockResolvedValue(
    JSON.stringify({ userIds: [USER_A], isShared: false, ownerId: null, householdId: null }),
  );
});

const validDebt = {
  name:                 "Sapphire",
  type:                 "credit_card",
  balanceCents:         500_000,
  originalBalanceCents: 500_000,
  aprBasisPoints:       2200,
  minPaymentCents:      2500,
  payoffStrategy:       "avalanche" as const,
};

describe("POST /api/debts — accountId ownership", () => {
  it("400 when accountId does not belong to the caller", async () => {
    // The first .first() call is the ownership check; return null → not owned.
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);

    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST",
      body: JSON.stringify({ ...validDebt, accountId: ACCOUNT_BAD }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
    // The INSERT must NEVER have been issued.
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("201 when accountId belongs to the caller", async () => {
    // Ownership check returns a row, then the INSERT succeeds.
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ ok: 1 });
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST",
      body: JSON.stringify({ ...validDebt, accountId: ACCOUNT_OK }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(201);
    // The ownership query must have been bound to (accountId, USER_A) — not
    // (accountId, something attacker-controlled).
    const ownershipBind = env.DB_CORE._stmt.bind.mock.calls.find(
      (c: unknown[]) => c.includes(ACCOUNT_OK) && c.includes(USER_A),
    );
    expect(ownershipBind).toBeDefined();
  });

  it("does not run the ownership check when accountId is null", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST",
      body: JSON.stringify({ ...validDebt, accountId: null }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(201);
    // Only the INSERT — no preceding SELECT for ownership.
    expect(env.DB_CORE._stmt.first).not.toHaveBeenCalled();
  });

  it("rejects an obviously-invalid (non-UUID) accountId via schema, not ownership", async () => {
    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST",
      body: JSON.stringify({ ...validDebt, accountId: "not-a-uuid" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
    expect(env.DB_CORE._stmt.first).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/debts/[id] — accountId ownership", () => {
  it("400 when re-pointing to an unowned accountId", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    const { PATCH } = await import("@/app/api/debts/[id]/route");
    const res = await PATCH(
      new NextRequest(`http://localhost/api/debts/${DEBT_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ accountId: ACCOUNT_BAD }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: DEBT_ID }) },
    );
    expect(res.status).toBe(400);
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("200 when re-pointing to an owned accountId", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ ok: 1 });
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { PATCH } = await import("@/app/api/debts/[id]/route");
    const res = await PATCH(
      new NextRequest(`http://localhost/api/debts/${DEBT_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ accountId: ACCOUNT_OK }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: DEBT_ID }) },
    );
    expect(res.status).toBe(200);
  });

  it("does not run the ownership check on APR-only PATCH", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { PATCH } = await import("@/app/api/debts/[id]/route");
    const res = await PATCH(
      new NextRequest(`http://localhost/api/debts/${DEBT_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ aprBasisPoints: 2400 }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: DEBT_ID }) },
    );
    expect(res.status).toBe(200);
    expect(env.DB_CORE._stmt.first).not.toHaveBeenCalled();
  });
});
