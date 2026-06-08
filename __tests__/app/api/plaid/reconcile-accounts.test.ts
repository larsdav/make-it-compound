/**
 * POST /api/plaid/items/[itemId]/reconcile-accounts
 *
 * After Account Select (manage mode) closes, this diffs our local rows for the
 * Item against what Plaid still returns and detaches the removed accounts.
 *
 *   1. Auth required → 401
 *   2. Non-owner / unknown item → 404 (no enumeration)
 *   3. Plaid /accounts/get failure → 502
 *   4. Happy path: removed accounts are detached to manual + returned with
 *      their transaction counts; survivors are left alone
 *   5. No change (everything still present) → { removed: [] }, no detach writes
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

const accountsGetMock = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient:  () => ({ accountsGet: accountsGetMock }),
  callPlaid:          (fn: () => unknown) => fn(),
  classifyPlaidError: () => ({ category: "unknown", errorCode: "BOOM", userMessage: "Plaid error" }),
}));

jest.mock("@/lib/encryption", () => ({
  decryptStoredPlaidAccessToken: () => "access-token",
  decryptAccountMask: (v: string) => v.replace("enc:", ""),
}));

const invalidateMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/accounts-cache", () => ({
  invalidateAccountsForUser: (...a: unknown[]) => invalidateMock(...a),
}));

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({
  auditAction: (...a: unknown[]) => auditMock(...a),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM   = "11111111-1111-4111-8111-111111111111";
const ACCT_KEEP   = "22222222-2222-4222-8222-222222222222";
const ACCT_REMOVE = "33333333-3333-4333-8333-333333333333";

type Run = { sql: string; bindings: unknown[] };
const coreWrites: Run[] = [];

// Stored accounts for the item (both still Plaid-linked).
let storedAccounts: Array<{ id: string; name: string; mask: string | null; plaid_account_id: string }>;
let itemRow: { id: string; user_id: string; access_token_encrypted: string; institution_name: string | null } | null;

function req(): NextRequest {
  return new NextRequest(`http://localhost/api/plaid/items/${ITEM}/reconcile-accounts`, { method: "POST" });
}
const ctx = { params: Promise.resolve({ itemId: ITEM }) };

beforeEach(() => {
  jest.clearAllMocks();
  coreWrites.length = 0;
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });

  itemRow = { id: ITEM, user_id: USER_A, access_token_encrypted: "enc:tok", institution_name: "Chase" };
  storedAccounts = [
    { id: ACCT_KEEP,   name: "Checking", mask: "enc:1111", plaid_account_id: "plaid-keep" },
    { id: ACCT_REMOVE, name: "Savings",  mask: "enc:2222", plaid_account_id: "plaid-remove" },
  ];
  // Plaid still reports only the "keep" account.
  accountsGetMock.mockResolvedValue({ data: { accounts: [{ account_id: "plaid-keep" }] } });

  // Route DB_CORE statements by SQL.
  env.DB_CORE.prepare.mockImplementation((sql: string) => ({
    bind: (...bindings: unknown[]) => ({
      first: async () => (/FROM plaid_items/.test(sql) ? itemRow : null),
      all:   async () => (/FROM accounts/.test(sql) ? { results: storedAccounts } : { results: [] }),
      run:   async () => { coreWrites.push({ sql, bindings }); return { success: true, meta: { changes: 1 } }; },
    }),
  }));

  // Ledger: transaction count per removed account.
  env.DB_LEDGER.prepare.mockImplementation(() => ({
    bind: () => ({ first: async () => ({ n: 7 }) }),
  }));
});

it("returns 401 when unauthenticated", async () => {
  mockGetApiUser.mockResolvedValue(null);
  const { POST } = await import("@/app/api/plaid/items/[itemId]/reconcile-accounts/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(401);
});

it("returns 404 for an item the caller doesn't own", async () => {
  itemRow = { id: ITEM, user_id: "someone-else", access_token_encrypted: "enc:tok", institution_name: null };
  const { POST } = await import("@/app/api/plaid/items/[itemId]/reconcile-accounts/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(404);
  expect(accountsGetMock).not.toHaveBeenCalled();
});

it("returns 404 when the item doesn't exist", async () => {
  itemRow = null;
  const { POST } = await import("@/app/api/plaid/items/[itemId]/reconcile-accounts/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(404);
});

it("returns 502 when Plaid /accounts/get fails", async () => {
  accountsGetMock.mockRejectedValue(new Error("plaid down"));
  const { POST } = await import("@/app/api/plaid/items/[itemId]/reconcile-accounts/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(502);
});

it("detaches removed accounts to manual and returns them with txn counts", async () => {
  const { POST } = await import("@/app/api/plaid/items/[itemId]/reconcile-accounts/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(200);
  const body = await res.json() as { removed: Array<{ id: string; name: string; mask: string | null; transactionCount: number }> };

  // Only the de-selected account is reported.
  expect(body.removed).toHaveLength(1);
  expect(body.removed[0]).toEqual({
    id: ACCT_REMOVE, name: "Savings", mask: "2222", transactionCount: 7,
  });

  // It was detached to manual (is_manual=1, plaid linkage nulled), scoped to (id, user).
  const detach = coreWrites.find((w) => /UPDATE accounts SET/.test(w.sql) && /is_manual\s*=\s*1/.test(w.sql));
  expect(detach).toBeDefined();
  expect(detach!.sql).toMatch(/plaid_account_id\s*=\s*NULL/);
  expect(detach!.sql).toMatch(/plaid_item_id\s*=\s*NULL/);
  expect(detach!.bindings).toEqual([ACCT_REMOVE, USER_A]);

  // The surviving account is never written.
  expect(coreWrites.some((w) => w.bindings.includes(ACCT_KEEP))).toBe(false);

  expect(invalidateMock).toHaveBeenCalledWith(USER_A, env);
  expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
    action: "plaid.account_removed", success: true,
  }));
});

it("returns an empty list and writes nothing when no account was removed", async () => {
  accountsGetMock.mockResolvedValue({ data: { accounts: [{ account_id: "plaid-keep" }, { account_id: "plaid-remove" }] } });
  const { POST } = await import("@/app/api/plaid/items/[itemId]/reconcile-accounts/route");
  const res = await POST(req(), ctx);
  expect(res.status).toBe(200);
  const body = await res.json() as { removed: unknown[] };
  expect(body.removed).toEqual([]);
  expect(coreWrites.some((w) => /UPDATE accounts SET/.test(w.sql))).toBe(false);
  expect(invalidateMock).not.toHaveBeenCalled();
});
