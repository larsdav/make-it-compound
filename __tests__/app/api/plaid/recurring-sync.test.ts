/**
 * POST /api/plaid/recurring/sync — Compound Plus gate (2026-07-10).
 *
 * Bank-powered recurring/bill-stream sync is now a Plus feature. This covers
 * the route's own 402 `plus_required` gate — checked BEFORE the rate limit
 * and before any DB work / call into syncRecurringStreams (which
 * double-gates the same way internally; see lib/plaid/recurring.test.ts).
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

const mockIsPlusTier = jest.fn();
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier:         (...a: unknown[]) => mockIsPlusTier(...a),
  PLUS_REQUIRED_CODE: "plus_required",
}));

const mockSyncRecurringStreams = jest.fn();
jest.mock("@/lib/plaid/recurring", () => ({
  syncRecurringStreams: (...a: unknown[]) => mockSyncRecurringStreams(...a),
}));

jest.mock("@/lib/plaid", () => ({
  classifyPlaidError: () => ({ errorCode: "BOOM", userMessage: "Plaid error" }),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function req(body: unknown = {}): NextRequest {
  return new NextRequest("http://localhost/api/plaid/recurring/sync", {
    method:  "POST",
    body:    JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  mockIsPlusTier.mockResolvedValue(true);
  mockSyncRecurringStreams.mockResolvedValue({ upserted: 0, tombstoned: 0 });

  env.DB_CORE.prepare.mockImplementation((sql: string) => ({
    bind: () => ({
      first: async () => null,
      all:   async () => (/FROM plaid_items/.test(sql) ? { results: [{ item_id: "item-1" }] } : { results: [] }),
      run:   async () => ({ success: true, meta: { changes: 0 } }),
    }),
  }));
  env.DB_LEDGER.prepare.mockImplementation(() => ({
    bind: () => ({
      first: async () => null,
      all:   async () => ({ results: [] }),
      run:   async () => ({ success: true, meta: { changes: 0 } }),
    }),
  }));
});

it("returns 401 when unauthenticated", async () => {
  mockGetApiUser.mockResolvedValue(null);
  const { POST } = await import("@/app/api/plaid/recurring/sync/route");
  const res = await POST(req());
  expect(res.status).toBe(401);
  expect(mockIsPlusTier).not.toHaveBeenCalled();
});

describe("Compound Plus gate", () => {
  it("returns 402 with code plus_required for a base-tier caller, before the rate limit or any sync", async () => {
    mockIsPlusTier.mockResolvedValue(false);
    const { POST } = await import("@/app/api/plaid/recurring/sync/route");
    const res = await POST(req());
    expect(res.status).toBe(402);
    const body = await res.json() as { error: string; code?: string };
    expect(body.code).toBe("plus_required");
    expect(mockSyncRecurringStreams).not.toHaveBeenCalled();
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("proceeds to sync every active item for a Plus-tier caller", async () => {
    mockIsPlusTier.mockResolvedValue(true);
    mockSyncRecurringStreams.mockResolvedValue({ upserted: 3, tombstoned: 1 });
    const { POST } = await import("@/app/api/plaid/recurring/sync/route");
    const res = await POST(req());
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; itemsSynced: number; upserted: number; tombstoned: number };
    expect(body.ok).toBe(true);
    expect(body.itemsSynced).toBe(1);
    expect(body.upserted).toBe(3);
    expect(body.tombstoned).toBe(1);
    expect(mockSyncRecurringStreams).toHaveBeenCalledWith("item-1", env);
  });
});
