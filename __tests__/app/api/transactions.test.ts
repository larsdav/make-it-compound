/**
 * GET /api/transactions, GET/PATCH /api/transactions/[id]
 *
 * Covers:
 *   - 401 when unauthenticated
 *   - happy path returns cursor-paginated rows
 *   - PATCH binds user_id from session (cross-user attempt → 404)
 *   - Bad input → 400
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
  auditAction:   jest.fn().mockResolvedValue(undefined),
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TXN_B  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
});

describe("GET /api/transactions", () => {
  it("401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions"));
    expect(res.status).toBe(401);
  });

  it("returns rows + nextCursor on happy path", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true,
      meta: {},
      results: [
        { id: "t1", date: "2026-05-15", merchant_name: "Coffee", name: "Starbucks",
          amount_cents: 500, category_id: null, account_id: "acc1", notes: null,
          pending: 0, created_at: "2026-05-15T10:00:00Z" },
      ],
    });
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=10"));
    expect(res.status).toBe(200);
    const body = await res.json() as { transactions: Array<{ merchantName: string }>; nextCursor: string | null };
    expect(body.transactions).toHaveLength(1);
    expect(body.transactions[0]!.merchantName).toBe("Coffee");
    expect(body.nextCursor).toBeNull();
  });

  it("400 for invalid query (bad limit)", async () => {
    const { GET } = await import("@/app/api/transactions/route");
    const res = await GET(new NextRequest("http://localhost/api/transactions?limit=999"));
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/transactions/[id]", () => {
  it("404 when no row matches user_id (cross-user attempt)", async () => {
    // Simulate "row belongs to another user" — UPDATE affects 0 rows.
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({ notes: "stolen" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    expect(res.status).toBe(404);
  });

  it("binds session user_id (not the request body) on UPDATE", async () => {
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    env.DB_LEDGER._stmt.first.mockResolvedValue({
      id: TXN_B, date: "2026-05-15", merchant_name: null, name: "x",
      amount_cents: 100, category_id: null, account_id: "acc1", notes: "ok",
      pending: 0, created_at: "2026-05-15T10:00:00Z",
    });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({ notes: "ok" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    // Verify USER_A was bound — never the txn id alone, never a body-supplied user.
    const lastBind = env.DB_LEDGER._stmt.bind.mock.calls.at(-1) ?? [];
    expect(lastBind).toContain(USER_A);
  });

  it("stamps category_source='user' + ai_confidence='high' when assigning a category (web parity)", async () => {
    const CAT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({ categoryId: CAT }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    const updateSql = env.DB_LEDGER.prepare.mock.calls
      .map((c) => c[0] as string)
      .find((s) => /UPDATE transactions SET/.test(s)) ?? "";
    // Must mirror the Server Action so a later AI sync can't overwrite the choice.
    expect(updateSql).toMatch(/ai_confidence = CASE WHEN \? IS NOT NULL THEN 'high'/);
    expect(updateSql).toMatch(/category_source = CASE WHEN \? IS NOT NULL THEN 'user'/);
    // categoryId is bound three times (category_id + the two CASE guards) on
    // the UPDATE call (a separate SELECT-back binds only id + user_id).
    const updateBind = env.DB_LEDGER._stmt.bind.mock.calls
      .find((c: unknown[]) => c.filter((b: unknown) => b === CAT).length === 3);
    expect(updateBind).toBeDefined();
  });

  it("400 for empty body", async () => {
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/transactions/" + TXN_B, {
        method: "PATCH",
        body: JSON.stringify({}),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: TXN_B }) },
    );
    expect(res.status).toBe(400);
  });

  it("400 for malformed id", async () => {
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/transactions/not-a-uuid", {
        method: "PATCH",
        body: JSON.stringify({ notes: "x" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(res.status).toBe(400);
  });
});
