/**
 * POST /api/plaid/link-token/create — token modes.
 *
 *   • create  → requests `products`, no update block
 *   • reauth  → passes the stored access_token, omits `products`, NO Account Select
 *   • manage  → passes the stored access_token, omits `products`, ADDS
 *               update.account_selection_enabled (the single-account-removal flow)
 *   • manage/reauth on an item the caller doesn't own → 404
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

jest.mock("@/lib/rate-limit", () => ({
  rateLimit: () => ({ allowed: true, resetAt: Date.now() + 60_000 }),
}));

const linkTokenCreateMock = jest.fn();
jest.mock("@/lib/plaid", () => ({
  createPlaidClient:  () => ({ linkTokenCreate: linkTokenCreateMock }),
  callPlaid:          (fn: () => unknown) => fn(),
  classifyPlaidError: () => ({ category: "unknown", errorCode: "BOOM", errorType: "X", userMessage: "Plaid error" }),
  PLAID_PRODUCTS:                ["transactions"],
  PLAID_COUNTRY_CODES:           ["US"],
  additionalConsentedProducts:   () => [],
}));

jest.mock("@/lib/encryption", () => ({
  decryptPlaidAccessToken: () => "decrypted-access-token",
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ITEM   = "11111111-1111-4111-8111-111111111111";

let itemRow: { access_token_encrypted: string } | null;

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/plaid/link-token/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  itemRow = { access_token_encrypted: "enc:tok" };
  linkTokenCreateMock.mockResolvedValue({ data: { link_token: "link-sandbox-xyz", expiration: "2026-01-01T00:00:00Z" } });
  env.DB_CORE.prepare.mockImplementation(() => ({
    bind: () => ({ first: async () => itemRow }),
  }));
});

it("returns 401 when unauthenticated", async () => {
  mockGetApiUser.mockResolvedValue(null);
  const { POST } = await import("@/app/api/plaid/link-token/create/route");
  const res = await POST(req({ mode: "create" }));
  expect(res.status).toBe(401);
});

it("create mode requests products and no update block", async () => {
  const { POST } = await import("@/app/api/plaid/link-token/create/route");
  const res = await POST(req({ mode: "create" }));
  expect(res.status).toBe(200);
  const arg = linkTokenCreateMock.mock.calls[0]![0] as Record<string, unknown>;
  expect(arg.products).toEqual(["transactions"]);
  expect(arg.update).toBeUndefined();
  expect(arg.access_token).toBeUndefined();
  // Wire contract (PlaidLinkTokenResponse): snake_case `link_token`. Drifting
  // to camelCase crashes the mobile Plaid SDK with an undefined token.
  const body = (await res.json()) as { link_token?: string };
  expect(body.link_token).toBe("link-sandbox-xyz");
});

it("reauth mode passes the access_token, omits products, and does NOT enable Account Select", async () => {
  const { POST } = await import("@/app/api/plaid/link-token/create/route");
  const res = await POST(req({ mode: "reauth", itemId: ITEM }));
  expect(res.status).toBe(200);
  const arg = linkTokenCreateMock.mock.calls[0]![0] as Record<string, unknown>;
  expect(arg.access_token).toBe("decrypted-access-token");
  expect(arg.products).toBeUndefined();
  expect(arg.update).toBeUndefined();
});

it("manage mode passes the access_token AND enables Account Select", async () => {
  const { POST } = await import("@/app/api/plaid/link-token/create/route");
  const res = await POST(req({ mode: "manage", itemId: ITEM }));
  expect(res.status).toBe(200);
  const arg = linkTokenCreateMock.mock.calls[0]![0] as Record<string, unknown>;
  expect(arg.access_token).toBe("decrypted-access-token");
  expect(arg.products).toBeUndefined();
  expect(arg.update).toEqual({ account_selection_enabled: true });
});

it("returns 404 for manage on an item the caller doesn't own", async () => {
  itemRow = null; // ownership query (id + user_id) yields nothing
  const { POST } = await import("@/app/api/plaid/link-token/create/route");
  const res = await POST(req({ mode: "manage", itemId: ITEM }));
  expect(res.status).toBe(404);
  expect(linkTokenCreateMock).not.toHaveBeenCalled();
});

it("rejects a manage request with a non-uuid itemId (400)", async () => {
  const { POST } = await import("@/app/api/plaid/link-token/create/route");
  const res = await POST(req({ mode: "manage", itemId: "nope" }));
  expect(res.status).toBe(400);
});
