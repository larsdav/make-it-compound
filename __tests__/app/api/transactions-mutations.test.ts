/**
 * Mobile-parity mutations on the transactions surface:
 *
 *   POST   /api/transactions       — createTransaction
 *   DELETE /api/transactions/[id]  — deleteTransaction (is_manual=1 only)
 *   POST   /api/transactions/bulk  — bulkUpdateTransactionCategory + bulkDeleteTransactions
 *
 *   1. Auth + Zod gates on every entry point
 *   2. POST sets is_manual=1 + correct income sign convention
 *   3. DELETE only matches manual rows (is_manual=1 in the WHERE clause)
 *   4. Bulk categorize bumps ai_confidence='high' when assigning a real category
 *   5. Bulk delete + bulk categorize cap at 500 ids
 *   6. Cross-user safety: WHERE clause always binds the caller's user_id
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

const invalidateRecurringMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/recurring", () => ({
  invalidateRecurringCaches: (...args: unknown[]) => invalidateRecurringMock(...args),
}));

const anomalyMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: (...args: unknown[]) => anomalyMock(...args),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TX     = "11111111-1111-4111-8111-111111111111";
const ACCT   = "22222222-2222-4222-8222-222222222222";
const CAT    = "33333333-3333-4333-8333-333333333333";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });

  // Wire DB_LEDGER (transactions live there, not DB_CORE).
  const stmt = env.DB_LEDGER._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_LEDGER.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  stmt.first.mockResolvedValue(null);
});

function jsonReq(url: string, body: unknown, method = "POST"): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

// ── POST /api/transactions ────────────────────────────────────────────────

describe("POST /api/transactions", () => {
  const validBody = {
    date:       "2026-05-20",
    name:       "Coffee",
    amount:     "4.50",
    accountId:  ACCT,
    categoryId: CAT,
    notes:      "morning",
    isIncome:   false,
  };

  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", validBody));
    expect(res.status).toBe(401);
  });

  it("400 on malformed date", async () => {
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", { ...validBody, date: "05/20/2026" }));
    expect(res.status).toBe(400);
  });

  it("400 on non-uuid accountId", async () => {
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", { ...validBody, accountId: "x" }));
    expect(res.status).toBe(400);
  });

  it("inserts a manual expense (is_manual=1, positive amount)", async () => {
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", validBody));
    expect(res.status).toBe(201);
    const body = await res.json() as Record<string, unknown>;
    expect(typeof body.id).toBe("string");

    expect(calls[0]!.sql).toMatch(/INSERT INTO transactions/);
    expect(calls[0]!.sql).toMatch(/is_manual\)/);
    // amount_cents bound at index 5 (id, user_id, date, name, merchant, amount, ...)
    expect(calls[0]!.bindings[1]).toBe(USER_A);
    expect(calls[0]!.bindings[5]).toBe(450);
    expect(calls[0]!.bindings[6]).toBe(CAT);
    expect(calls[0]!.bindings[7]).toBe(ACCT);
    // Parity with the web Server Action + bulk route: a create busts the
    // transaction-derived caches (recurring/bills/income + dashboard aggregates).
    expect(invalidateRecurringMock).toHaveBeenCalledWith(USER_A, env);
  });

  it("income is stored as a NEGATIVE amount_cents (sign convention matches Server Action)", async () => {
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", {
      ...validBody, amount: "100.00", isIncome: true,
    }));
    expect(res.status).toBe(201);
    expect(calls[0]!.bindings[5]).toBe(-10000);
  });

  it("nullable categoryId defaults to null on insert", async () => {
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", {
      date: "2026-05-20", name: "X", amount: "1.00", accountId: ACCT,
    }));
    expect(res.status).toBe(201);
    expect(calls[0]!.bindings[6]).toBeNull();
  });
});

// ── DELETE /api/transactions/[id] ────────────────────────────────────────

describe("DELETE /api/transactions/[id]", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { DELETE } = await import("@/app/api/transactions/[id]/route");
    const res = await DELETE(
      jsonReq("http://localhost/api/transactions/" + TX, {}, "DELETE"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(401);
  });

  it("400 on bad uuid", async () => {
    const { DELETE } = await import("@/app/api/transactions/[id]/route");
    const res = await DELETE(
      jsonReq("http://localhost/api/transactions/bad", {}, "DELETE"),
      { params: Promise.resolve({ id: "bad" }) },
    );
    expect(res.status).toBe(400);
  });

  it("WHERE clause includes is_manual=1 so Plaid rows are protected", async () => {
    const { DELETE } = await import("@/app/api/transactions/[id]/route");
    const res = await DELETE(
      jsonReq("http://localhost/api/transactions/" + TX, {}, "DELETE"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/DELETE FROM transactions WHERE id = \? AND user_id = \? AND is_manual = 1/);
    expect(calls[0]!.bindings).toEqual([TX, USER_A]);
    // A successful delete busts the transaction-derived caches (parity fix).
    expect(invalidateRecurringMock).toHaveBeenCalledWith(USER_A, env);
  });

  it("404 + anomaly on no-match (likely Plaid row or wrong user)", async () => {
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { DELETE } = await import("@/app/api/transactions/[id]/route");
    const res = await DELETE(
      jsonReq("http://localhost/api/transactions/" + TX, {}, "DELETE"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(404);
    expect(anomalyMock).toHaveBeenCalledWith(expect.objectContaining({
      requestingUserId: USER_A,
      targetResourceId: TX,
      resourceType:     "transaction",
    }));
    // No row changed → no cache bust (the bust sits after the changes>0 guard).
    expect(invalidateRecurringMock).not.toHaveBeenCalled();
  });
});

// ── PATCH /api/transactions/[id] ─────────────────────────────────────────

describe("PATCH /api/transactions/[id]", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { categoryId: CAT }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(401);
  });

  it("recategorize busts the transaction-derived caches (parity fix)", async () => {
    // Follow-up SELECT must return a row so the handler 200s instead of 404ing.
    env.DB_LEDGER._stmt.first.mockResolvedValue({
      id: TX, date: "2026-05-20", merchant_name: "Coffee", name: "Coffee",
      amount_cents: 450, category_id: CAT, account_id: ACCT, notes: null,
      pending: 0, merchant_logo_url: null, created_at: "2026-05-20T00:00:00Z",
      excluded_from_rate: 0,
    });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { categoryId: CAT }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    expect(invalidateRecurringMock).toHaveBeenCalledWith(USER_A, env);
  });
});

// ── POST /api/transactions/bulk ──────────────────────────────────────────

describe("POST /api/transactions/bulk", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "categorize", ids: [TX], categoryId: CAT,
    }));
    expect(res.status).toBe(401);
  });

  it("400 on unknown op", async () => {
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "explode", ids: [TX],
    }));
    expect(res.status).toBe(400);
  });

  it("400 on empty ids array", async () => {
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "delete", ids: [],
    }));
    expect(res.status).toBe(400);
  });

  it("400 when ids exceeds 500", async () => {
    const tooMany = Array.from({ length: 501 }, (_, i) =>
      `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`);
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "delete", ids: tooMany,
    }));
    expect(res.status).toBe(400);
  });

  it("categorize → UPDATE with ai_confidence bump when assigning a real category", async () => {
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "categorize", ids: [TX], categoryId: CAT,
    }));
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/UPDATE transactions SET category_id/);
    expect(calls[0]!.sql).toMatch(/ai_confidence\s+= CASE WHEN \? IS NOT NULL THEN 'high'/);
    // Mobile parity: must also stamp category_source='user' (via the shared
    // dbBulkCategorize helper) so a later AI sync won't overwrite the choice.
    expect(calls[0]!.sql).toMatch(/category_source\s+= CASE WHEN \? IS NOT NULL THEN 'user'/);
    // bindings: (categoryId ×3 for the three CASE/SET refs, ...ids, scope)
    expect(calls[0]!.bindings).toEqual([CAT, CAT, CAT, TX, USER_A]);
    expect(invalidateRecurringMock).toHaveBeenCalledWith(USER_A, env);
  });

  it("categorize with null categoryId preserves ai_confidence (CASE WHEN false branch)", async () => {
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "categorize", ids: [TX], categoryId: null,
    }));
    expect(res.status).toBe(200);
    expect(calls[0]!.bindings[0]).toBeNull();
    expect(calls[0]!.bindings[1]).toBeNull();
  });

  it("delete uses is_manual=1 in the WHERE clause", async () => {
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "delete", ids: [TX],
    }));
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/DELETE FROM transactions/);
    expect(calls[0]!.sql).toMatch(/is_manual = 1/);
    expect(calls[0]!.bindings).toEqual([TX, USER_A]);
  });
});
