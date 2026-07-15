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

// Control the household read scope directly (keep the pure `householdScopeSql`
// real) so we can drive both the solo path and a 2-member household without
// plumbing profile/household rows through the shared D1 statement mock.
const mockHouseholdScope = jest.fn();
jest.mock("@/lib/household", () => {
  const actual = jest.requireActual("@/lib/household");
  return { ...actual, getHouseholdReadScope: (...a: unknown[]) => mockHouseholdScope(...a) };
});

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HH     = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TX     = "11111111-1111-4111-8111-111111111111";
const ACCT   = "22222222-2222-4222-8222-222222222222";
const CAT    = "33333333-3333-4333-8333-333333333333";

const SOLO   = { userIds: [USER_A], isShared: false, ownerId: null, householdId: null };
const SHARED = { userIds: [USER_A, USER_B], isShared: true, ownerId: USER_A, householdId: HH };

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  // Default every test to the solo scope — `user_id IN (?)` with the caller's
  // id, byte-identical to the old `user_id = ?`. Household tests override.
  mockHouseholdScope.mockResolvedValue(SOLO);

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

  // Ownership guards (TXN-8) hit DB_CORE: `SELECT 1 AS hit FROM accounts|
  // categories WHERE id = ? AND user_id IN (…)`. Default both to owned so the
  // happy-path tests exercise the insert; the reject tests override per-call.
  const coreStmt = env.DB_CORE._stmt;
  let coreSql = "";
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    coreSql = sql;
    return coreStmt;
  });
  coreStmt.bind.mockImplementation(() => coreStmt);
  coreStmt.first.mockImplementation(async () => {
    if (coreSql.includes("FROM accounts") || coreSql.includes("FROM categories")) {
      return { hit: 1 };
    }
    return null;
  });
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

  // TXN-8 (2026-07-01 audit): the REST mirror validates account/category
  // ownership against the household scope, same stable codes as the web action.
  it("400 account_not_found when the account id is outside the caller's scope", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue(null); // ownership lookup misses
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", validBody));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "account_not_found" });
    expect(calls.filter((c) => c.sql.includes("INSERT INTO transactions"))).toHaveLength(0);
  });

  it("400 category_not_found when the category id is outside the caller's scope", async () => {
    const coreStmt = env.DB_CORE._stmt;
    let coreSql = "";
    env.DB_CORE.prepare.mockImplementation((sql: string) => { coreSql = sql; return coreStmt; });
    coreStmt.first.mockImplementation(async () =>
      coreSql.includes("FROM accounts") ? { hit: 1 } : null,
    );
    const { POST } = await import("@/app/api/transactions/route");
    const res = await POST(jsonReq("http://localhost/api/transactions", validBody));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "category_not_found" });
    expect(calls.filter((c) => c.sql.includes("INSERT INTO transactions"))).toHaveLength(0);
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
      id: TX, user_id: USER_A, date: "2026-05-20", merchant_name: "Coffee", name: "Coffee",
      amount_cents: 450, category_id: CAT, account_id: ACCT, notes: null,
      pending: 0, merchant_logo_url: null, created_at: "2026-05-20T00:00:00Z",
      excluded_from_rate: 0, is_manual: 0,
    });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { categoryId: CAT }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    expect(invalidateRecurringMock).toHaveBeenCalledWith(USER_A, env);
  });

  // ── Manual core-field edits (2026-07-15) ─────────────────────────────────

  function mockFreshRow() {
    env.DB_LEDGER._stmt.first.mockResolvedValue({
      id: TX, user_id: USER_A, date: "2026-05-20", merchant_name: "Coffee", name: "Coffee",
      amount_cents: 450, category_id: CAT, account_id: ACCT, notes: null,
      pending: 0, merchant_logo_url: null, created_at: "2026-05-20T00:00:00Z",
      excluded_from_rate: 0, is_manual: 1,
    });
  }

  it("manual edit: owner-scoped is_manual=1 UPDATE, name tracks merchant_name", async () => {
    mockFreshRow();
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { name: "Rent", date: "2026-05-01", amount: "950.00" }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    const upd = calls.find((c) => c.sql.includes("is_manual = 1") && c.sql.startsWith("UPDATE"));
    expect(upd).toBeDefined();
    expect(upd!.sql).toContain("merchant_name = ?");
    // Owner-only scope: bare (id, user_id) — never the household IN clause.
    expect(upd!.sql).toContain("user_id = ?");
    expect(upd!.bindings).toEqual(expect.arrayContaining(["Rent", "2026-05-01", 95000, TX, USER_A]));
    expect(invalidateRecurringMock).toHaveBeenCalledWith(USER_A, env);
  });

  it("manual edit: income stores negative and clears the one-off flag", async () => {
    mockFreshRow();
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { amount: "10.00", isIncome: true }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    const upd = calls.find((c) => c.sql.includes("is_manual = 1") && c.sql.startsWith("UPDATE"));
    expect(upd!.bindings).toContain(-1000);
    expect(upd!.sql).toContain("excluded_from_rate = 0");
  });

  it("manual edit: 409 has_splits when a split exists and the amount changes", async () => {
    const coreStmt = env.DB_CORE._stmt;
    coreStmt.first.mockImplementation(async () => ({ hit: 1 })); // split row found
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { amount: "25.00" }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(409);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("has_splits");
  });

  it("manual edit: 404 (+anomaly signal) when the row is synced or not the caller's", async () => {
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { name: "Nope" }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(404);
    expect(anomalyMock).toHaveBeenCalled();
  });

  it("manual edit: 400 on a zero amount", async () => {
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { amount: "0" }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(400);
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

// ── Household sharing: metadata editable by either member, delete owner-only ──
//
// The feature's actual contract. Every test above runs SOLO, where the scope
// collapses to a single id and `user_id IN (?)` binds exactly like the old
// `user_id = ?` — so they'd still pass if someone reverted the scoping. These
// drive a real 2-member household (USER_A editing, USER_B owns the row) and
// assert the IN-clause expansion on edits AND its ABSENCE on deletes.
describe("household sharing (member edits a sibling's row)", () => {
  it("PATCH expands the UPDATE to the household (category edit on a sibling's row)", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    // Follow-up SELECT returns the row OWNED BY USER_B so the handler 200s and
    // attaches `owner`. (DB_CORE profile lookup falls back to a generic name.)
    env.DB_LEDGER._stmt.first.mockResolvedValue({
      id: TX, user_id: USER_B, date: "2026-05-20", merchant_name: "Coffee", name: "Coffee",
      amount_cents: 450, category_id: CAT, account_id: ACCT, notes: null,
      pending: 0, merchant_logo_url: null, created_at: "2026-05-20T00:00:00Z",
      excluded_from_rate: 0, is_manual: 0,
    });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { categoryId: CAT }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    const upd = calls.find((c) => /UPDATE transactions SET/.test(c.sql))!;
    expect(upd.sql).toMatch(/user_id IN \(\?,\?\)/);
    expect(upd.bindings).toEqual([CAT, CAT, CAT, TX, USER_A, USER_B]);
    // The response carries the sibling's attribution chip data.
    const body = await res.json() as { owner?: { id: string } | null };
    expect(body.owner?.id).toBe(USER_B);
  });

  it("PATCH on a row OUTSIDE the household → 404 (0 rows changed)", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    env.DB_LEDGER._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/transactions/[id]/route");
    const res = await PATCH(
      jsonReq("http://localhost/api/transactions/" + TX, { categoryId: CAT }, "PATCH"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(404);
  });

  it("bulk categorize expands to the household", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "categorize", ids: [TX], categoryId: CAT,
    }));
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/user_id IN \(\?,\?\)/);
    expect(calls[0]!.bindings).toEqual([CAT, CAT, CAT, TX, USER_A, USER_B]);
  });

  it("bulk exclude expands to the household (spend rows only)", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "exclude", ids: [TX], excluded: true,
    }));
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/user_id IN \(\?,\?\) AND amount_cents > 0/);
    expect(calls[0]!.bindings).toEqual([1, TX, USER_A, USER_B]);
  });

  it("single DELETE stays OWNER-ONLY even in a household (no IN-clause)", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    const { DELETE } = await import("@/app/api/transactions/[id]/route");
    const res = await DELETE(
      jsonReq("http://localhost/api/transactions/" + TX, {}, "DELETE"),
      { params: Promise.resolve({ id: TX }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/user_id = \? AND is_manual = 1/);
    expect(calls[0]!.sql).not.toMatch(/user_id IN/);
    // Binds the CALLER only — never the sibling's id.
    expect(calls[0]!.bindings).toEqual([TX, USER_A]);
  });

  it("bulk delete stays OWNER-ONLY even in a household", async () => {
    mockHouseholdScope.mockResolvedValue(SHARED);
    const { POST } = await import("@/app/api/transactions/bulk/route");
    const res = await POST(jsonReq("http://localhost/api/transactions/bulk", {
      op: "delete", ids: [TX],
    }));
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/is_manual = 1/);
    expect(calls[0]!.sql).not.toMatch(/user_id IN/);
    expect(calls[0]!.bindings).toEqual([TX, USER_A]);
  });
});
