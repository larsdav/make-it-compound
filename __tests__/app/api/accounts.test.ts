/**
 * REST mirrors for the account Server Actions:
 *
 *   POST   /api/accounts        — createAccount
 *   PATCH  /api/accounts/[id]   — updateAccount + renameAccount
 *   DELETE /api/accounts/[id]   — deleteAccount
 *
 *   1. Auth required → 401
 *   2. Zod validation → 400
 *   3. POST inserts with caller's user_id + 201 { id }
 *   4. PATCH (name-only body) does a rename — UPDATE touches `name` only
 *   5. PATCH (full body) updates all columns
 *   6. DELETE binds (id, user_id) and returns 404 on no-match
 *   7. Cross-user PATCH/DELETE returns 404 — never widens to another user
 *   8. Mask is encrypted before storage on POST + PATCH-full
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
jest.mock("@/lib/audit", () => ({
  auditAction: (...args: unknown[]) => auditMock(...args),
}));

const invalidateMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/accounts-cache", () => ({
  invalidateAccountsForUser: (...args: unknown[]) => invalidateMock(...args),
}));

const anomalyMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/anomaly", () => ({
  detectUnauthorizedAccess: (...args: unknown[]) => anomalyMock(...args),
}));

const ENCRYPT_PREFIX = "enc:";
jest.mock("@/lib/encryption", () => ({
  encryptAccountMask: (v: string) => ENCRYPT_PREFIX + v,
  decryptAccountMask: (v: string) => v.replace(ENCRYPT_PREFIX, ""),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCT   = "11111111-1111-4111-8111-111111111111";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });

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
  // Default: every UPDATE/DELETE matches one row.
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

function jsonReq(method: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/accounts", {
    method,
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

const validInput = {
  name:             "My Checking",
  institutionName:  "Chase",
  mask:             "1234",
  type:             "depository",
  subtype:          "checking",
  currentBalance:   "1234.56",
  availableBalance: "1234.56",
};

// ── POST /api/accounts ─────────────────────────────────────────────────────

describe("POST /api/accounts", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/accounts/route");
    const res = await POST(jsonReq("POST", validInput));
    expect(res.status).toBe(401);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("returns 400 on invalid currency string", async () => {
    const { POST } = await import("@/app/api/accounts/route");
    const res = await POST(jsonReq("POST", { ...validInput, currentBalance: "1.234567" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 on missing required name", async () => {
    const { POST } = await import("@/app/api/accounts/route");
    const res = await POST(jsonReq("POST", { ...validInput, name: "" }));
    expect(res.status).toBe(400);
  });

  it("inserts with the authenticated user_id, encrypts mask, returns 201 with new id", async () => {
    const { POST } = await import("@/app/api/accounts/route");
    const res = await POST(jsonReq("POST", validInput));
    expect(res.status).toBe(201);
    const body = await res.json() as Record<string, unknown>;
    expect(typeof body.id).toBe("string");
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/INSERT INTO accounts/);
    // (id, user_id, name, institution, mask, type, subtype, cur, avail)
    expect(calls[0]!.bindings[1]).toBe(USER_A);
    expect(calls[0]!.bindings[2]).toBe("My Checking");
    expect(calls[0]!.bindings[3]).toBe("Chase");
    expect(calls[0]!.bindings[4]).toBe(ENCRYPT_PREFIX + "1234");
    expect(calls[0]!.bindings[7]).toBe(123456);
    expect(calls[0]!.bindings[8]).toBe(123456);

    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER_A, action: "account.create", success: true,
    }));
    expect(invalidateMock).toHaveBeenCalledWith(USER_A, env);
  });

  it("stores null mask when omitted instead of encrypting empty string", async () => {
    const { POST } = await import("@/app/api/accounts/route");
    const res = await POST(jsonReq("POST", { ...validInput, mask: "" }));
    expect(res.status).toBe(201);
    expect(calls[0]!.bindings[4]).toBeNull();
  });
});

// ── PATCH /api/accounts/[id] ──────────────────────────────────────────────

describe("PATCH /api/accounts/[id]", () => {
  it("returns 401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { PATCH } = await import("@/app/api/accounts/[id]/route");
    const res = await PATCH(
      jsonReq("PATCH", { name: "x" }),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 on non-UUID id", async () => {
    const { PATCH } = await import("@/app/api/accounts/[id]/route");
    const res = await PATCH(
      jsonReq("PATCH", { name: "x" }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(res.status).toBe(400);
  });

  it("rename-only body issues an UPDATE that touches only `name`", async () => {
    const { PATCH } = await import("@/app/api/accounts/[id]/route");
    const res = await PATCH(
      jsonReq("PATCH", { name: "  Renamed  " }),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/UPDATE accounts SET\s*\n?\s*name\s*=/);
    expect(calls[0]!.sql).not.toMatch(/current_balance_cents/);
    expect(calls[0]!.bindings).toEqual(["Renamed", ACCT, USER_A]);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "account.update", metadata: { renamed: true },
    }));
  });

  it("full body issues a multi-column UPDATE bound to (id, user_id)", async () => {
    const { PATCH } = await import("@/app/api/accounts/[id]/route");
    const res = await PATCH(
      jsonReq("PATCH", validInput),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/current_balance_cents\s*=/);
    // Last two bindings must be (id, user_id) — never (user_id, id).
    const b = calls[0]!.bindings;
    expect(b[b.length - 2]).toBe(ACCT);
    expect(b[b.length - 1]).toBe(USER_A);
  });

  it("returns 404 (not 403) when WHERE matches no rows — cross-user safety", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/accounts/[id]/route");
    const res = await PATCH(
      jsonReq("PATCH", { name: "x" }),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(404);
    expect(anomalyMock).toHaveBeenCalledWith(expect.objectContaining({
      requestingUserId: USER_A,
      targetResourceId: ACCT,
      resourceType:     "account",
    }));
  });
});

// ── DELETE /api/accounts/[id] ─────────────────────────────────────────────

describe("DELETE /api/accounts/[id]", () => {
  it("returns 401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { DELETE } = await import("@/app/api/accounts/[id]/route");
    const res = await DELETE(
      jsonReq("DELETE", {}),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 on bad uuid", async () => {
    const { DELETE } = await import("@/app/api/accounts/[id]/route");
    const res = await DELETE(
      jsonReq("DELETE", {}),
      { params: Promise.resolve({ id: "nope" }) },
    );
    expect(res.status).toBe(400);
  });

  it("scopes DELETE to (id, user_id) and audits success", async () => {
    const { DELETE } = await import("@/app/api/accounts/[id]/route");
    const res = await DELETE(
      jsonReq("DELETE", {}),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.sql).toMatch(/DELETE FROM accounts WHERE id = \? AND user_id = \?/);
    expect(calls[0]!.bindings).toEqual([ACCT, USER_A]);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "account.delete", success: true,
    }));
  });

  it("also clears the account's transactions in the LEDGER db (cross-DB, no FK cascade)", async () => {
    const { DELETE } = await import("@/app/api/accounts/[id]/route");
    await DELETE(
      jsonReq("DELETE", {}),
      { params: Promise.resolve({ id: ACCT }) },
    );
    // The accounts row lives in core; transactions live in ledger — deleting
    // the account must explicitly delete its ledger transactions too.
    expect(env.DB_LEDGER.prepare).toHaveBeenCalledWith(
      expect.stringMatching(/DELETE FROM transactions WHERE user_id = \? AND account_id = \?/),
    );
    expect(env.DB_LEDGER._stmt.bind).toHaveBeenCalledWith(USER_A, ACCT);
  });

  it("does NOT touch the ledger when the account row wasn't found", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { DELETE } = await import("@/app/api/accounts/[id]/route");
    const res = await DELETE(
      jsonReq("DELETE", {}),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(404);
    expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
  });

  it("returns 404 + anomaly signal when no row matched", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { DELETE } = await import("@/app/api/accounts/[id]/route");
    const res = await DELETE(
      jsonReq("DELETE", {}),
      { params: Promise.resolve({ id: ACCT }) },
    );
    expect(res.status).toBe(404);
    expect(anomalyMock).toHaveBeenCalled();
    expect(invalidateMock).not.toHaveBeenCalled();
  });
});
