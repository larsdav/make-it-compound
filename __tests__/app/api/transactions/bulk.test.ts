/**
 * Tests for POST /api/transactions/bulk — cache-bust contract per op
 * (production-readiness audit 2026-07-01, TXN-2: the delete branch skipped
 * `invalidateRecurringCaches` while categorize/exclude busted).
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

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

const mockInvalidate = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/recurring", () => ({
  invalidateRecurringCaches: (...a: unknown[]) => mockInvalidate(...a),
}));

jest.mock("@/lib/analytics/track", () => ({
  track: jest.fn(),
}));

// Keep the pure householdScopeSql; pin the read scope to solo.
const mockHouseholdScope = jest.fn();
jest.mock("@/lib/household", () => {
  const actual = jest.requireActual("@/lib/household");
  return { ...actual, getHouseholdReadScope: (...a: unknown[]) => mockHouseholdScope(...a) };
});

import { POST } from "@/app/api/transactions/bulk/route";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TXN_1  = "11111111-1111-4111-8111-111111111111";
const TXN_2  = "22222222-2222-4222-8222-222222222222";
const CAT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";

function buildRequest(body: unknown) {
  return new NextRequest("http://localhost/api/transactions/bulk", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  mockHouseholdScope.mockResolvedValue({
    userIds: [USER_A], isShared: false, ownerId: null, householdId: null,
  });
  const stmt = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_LEDGER.withSession.mockReturnValue({
    prepare: env.DB_LEDGER.prepare,
    batch:   env.DB_LEDGER.batch,
    getBookmark: jest.fn().mockReturnValue(null),
  });
});

describe("POST /api/transactions/bulk", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST(buildRequest({ op: "delete", ids: [TXN_1] }));
    expect(res.status).toBe(401);
  });

  it("400 for an invalid body", async () => {
    const res = await POST(buildRequest({ op: "nope" }));
    expect(res.status).toBe(400);
  });

  it("op:categorize busts the transaction-derived caches", async () => {
    const res = await POST(buildRequest({ op: "categorize", ids: [TXN_1, TXN_2], categoryId: CAT_ID }));
    expect(res.status).toBe(200);
    expect(mockInvalidate).toHaveBeenCalledWith(USER_A, env);
  });

  it("op:delete busts the transaction-derived caches (TXN-2 regression)", async () => {
    const res = await POST(buildRequest({ op: "delete", ids: [TXN_1, TXN_2] }));
    expect(res.status).toBe(200);
    // Delete removes manual rows from every aggregate — the bust must fire
    // exactly like the categorize/exclude branches.
    expect(mockInvalidate).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledWith(USER_A, env);
    // And the DELETE itself kept its is_manual guard.
    const sqls = env.DB_LEDGER.prepare.mock.calls.map((c) => c[0] as string);
    expect(sqls.some((s) => /DELETE FROM transactions/.test(s) && /is_manual = 1/.test(s))).toBe(true);
  });

  it("op:exclude busts the transaction-derived caches", async () => {
    const res = await POST(buildRequest({ op: "exclude", ids: [TXN_1], excluded: true }));
    expect(res.status).toBe(200);
    expect(mockInvalidate).toHaveBeenCalledWith(USER_A, env);
  });
});
