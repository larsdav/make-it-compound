/**
 * POST /api/plaid/items/[itemId]/disconnect
 *
 *   1. Auth required → 401
 *   2. Non-owner / unknown item → 404 (no enumeration)
 *   3. Happy path: /item/remove called, status flipped to 'disconnected',
 *      and the response lists the item's accounts + their transaction counts
 *      so the client can offer to delete the history
 *   4. Already-disconnected item short-circuits
 *   5. Stored token is handed VERBATIM to decryptStoredPlaidAccessToken (the
 *      shared any-`enc:v<N>:`-format helper) — a rotated-key `enc:v2:` token
 *      must never be pre-mangled by a hand-rolled hex fallback
 *   6. Decrypt failure is best-effort: local row still flips, revoke retries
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

const itemRemoveMock = jest.fn().mockResolvedValue({ data: {} });
jest.mock("@/lib/plaid", () => ({
  createPlaidClient:  () => ({ itemRemove: itemRemoveMock }),
  callPlaid:          (fn: () => unknown) => fn(),
  classifyPlaidError: () => ({ errorCode: "BOOM", userMessage: "Plaid error" }),
}));

const decryptStoredMock = jest.fn((_raw: string) => "access-token");
jest.mock("@/lib/encryption", () => ({
  decryptStoredPlaidAccessToken: (raw: string) => decryptStoredMock(raw),
  decryptAccountMask: (v: string) => v.replace("enc:", ""),
}));

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({
  auditAction: (...a: unknown[]) => auditMock(...a),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM   = "11111111-1111-4111-8111-111111111111";
const ACCT1  = "22222222-2222-4222-8222-222222222222";
const ACCT2  = "33333333-3333-4333-8333-333333333333";

let itemRow: { id: string; user_id: string; access_token_encrypted: string; status: string; institution_name: string | null } | null;
let acctRows: Array<{ id: string; name: string; mask: string | null }>;

function req(): NextRequest {
  return new NextRequest(`http://localhost/api/plaid/items/${ITEM}/disconnect`, { method: "POST" });
}
const ctx = { params: Promise.resolve({ itemId: ITEM }) };

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  itemRow = { id: ITEM, user_id: USER_A, access_token_encrypted: "enc:tok", status: "active", institution_name: "Chase" };
  acctRows = [
    { id: ACCT1, name: "Checking", mask: "enc:1111" },
    { id: ACCT2, name: "Savings",  mask: "enc:2222" },
  ];

  env.DB_CORE.prepare.mockImplementation((sql: string) => ({
    bind: () => ({
      first: async () => (/FROM plaid_items/.test(sql) ? itemRow : null),
      all:   async () => (/FROM accounts/.test(sql) ? { results: acctRows } : { results: [] }),
      run:   async () => ({ success: true, meta: { changes: 1 } }),
    }),
  }));
  // Ledger txn counts: 5 for ACCT1, 0 for ACCT2.
  env.DB_LEDGER.prepare.mockImplementation(() => ({
    bind: (_u: string, accountId: string) => ({
      first: async () => ({ n: accountId === ACCT1 ? 5 : 0 }),
    }),
  }));
});

it("returns 401 when unauthenticated", async () => {
  mockGetApiUser.mockResolvedValue(null);
  const { POST } = await import("@/app/api/plaid/items/[itemId]/disconnect/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(401);
});

it("returns 404 for an item the caller doesn't own", async () => {
  itemRow = { id: ITEM, user_id: "other", access_token_encrypted: "enc:tok", status: "active", institution_name: null };
  const { POST } = await import("@/app/api/plaid/items/[itemId]/disconnect/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(404);
  expect(itemRemoveMock).not.toHaveBeenCalled();
});

it("revokes at Plaid and returns the accounts with their transaction counts", async () => {
  const { POST } = await import("@/app/api/plaid/items/[itemId]/disconnect/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(200);
  expect(itemRemoveMock).toHaveBeenCalled();
  const body = await res.json() as { ok: boolean; accounts: Array<{ id: string; name: string; mask: string | null; transactionCount: number }> };
  expect(body.ok).toBe(true);
  expect(body.accounts).toEqual([
    { id: ACCT1, name: "Checking", mask: "1111", transactionCount: 5 },
    { id: ACCT2, name: "Savings",  mask: "2222", transactionCount: 0 },
  ]);
  expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ action: "plaid.disconnect", success: true }));
});

it("hands the stored token verbatim to decryptStoredPlaidAccessToken (rotated enc:v2: format included)", async () => {
  itemRow = { id: ITEM, user_id: USER_A, access_token_encrypted: "enc:v2:rotated-ciphertext", status: "active", institution_name: "Chase" };
  decryptStoredMock.mockReturnValueOnce("access-decrypted-v2");
  const { POST } = await import("@/app/api/plaid/items/[itemId]/disconnect/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(200);
  // The raw stored value goes straight to the shared helper — no hand-rolled
  // prefix check / hex fallback in the route that would mangle a v2 token.
  expect(decryptStoredMock).toHaveBeenCalledWith("enc:v2:rotated-ciphertext");
  expect(itemRemoveMock).toHaveBeenCalledWith({ access_token: "access-decrypted-v2" });
  const body = await res.json() as { ok: boolean; plaidRevoked?: boolean };
  expect(body.ok).toBe(true);
  expect(body.plaidRevoked).toBe(true);
});

it("still disconnects locally when token decryption fails (best-effort revoke)", async () => {
  decryptStoredMock.mockImplementationOnce(() => { throw new Error("decrypt failed"); });
  const { POST } = await import("@/app/api/plaid/items/[itemId]/disconnect/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(200);
  expect(itemRemoveMock).not.toHaveBeenCalled();
  const body = await res.json() as { ok: boolean; plaidRevoked?: boolean; note?: string };
  expect(body.ok).toBe(true);
  expect(body.plaidRevoked).toBe(false);
  expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
    action:   "plaid.disconnect",
    metadata: expect.objectContaining({ plaid_revoked: false, plaid_error_code: "BOOM" }),
  }));
});

it("short-circuits an already-disconnected item", async () => {
  itemRow = { id: ITEM, user_id: USER_A, access_token_encrypted: "enc:tok", status: "disconnected", institution_name: "Chase" };
  const { POST } = await import("@/app/api/plaid/items/[itemId]/disconnect/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(200);
  const body = await res.json() as { ok: boolean; alreadyDisconnected?: boolean };
  expect(body.alreadyDisconnected).toBe(true);
  expect(itemRemoveMock).not.toHaveBeenCalled();
});
