/**
 * POST /api/billing/apple/verify — route-level tests: auth, body validation,
 * outcome → stable-code mapping (the mobile contract), and AppleApiError
 * handling. Sync behavior itself is pinned in the lib suite.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const getApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({ getApiUser: (...a: unknown[]) => getApiUser(...a) }));

const appleIapConfig = jest.fn();
jest.mock("@/lib/billing/apple/server-api", () => {
  const actual = jest.requireActual("@/lib/billing/apple/server-api");
  return { ...actual, appleIapConfig: (...a: unknown[]) => appleIapConfig(...a) };
});

const syncAppleSubscription = jest.fn();
jest.mock("@/lib/billing/apple/sync", () => ({
  syncAppleSubscription: (...a: unknown[]) => syncAppleSubscription(...a),
}));

const writeAuditLog = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ writeAuditLog: (...a: unknown[]) => writeAuditLog(...a) }));

function buildRequest(body: unknown) {
  return new NextRequest("http://localhost/api/billing/apple/verify", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

async function post(body: unknown) {
  const { POST } = await import("@/app/api/billing/apple/verify/route");
  return POST(buildRequest(body));
}

beforeEach(() => {
  jest.clearAllMocks();
  getApiUser.mockResolvedValue({ id: "user-1", email: "u@example.com" });
  appleIapConfig.mockReturnValue({ issuerId: "i", keyId: "k", privateKeyPem: "p", bundleId: "b", primaryEnv: "sandbox" });
  syncAppleSubscription.mockResolvedValue({
    outcome: "written", userId: "user-1", status: "active", plan: "monthly", tier: "plus", created: true,
  });
});

describe("POST /api/billing/apple/verify", () => {
  it("401s without an authenticated user", async () => {
    getApiUser.mockResolvedValue(null);
    const res = await post({ transactionId: "123" });
    expect(res.status).toBe(401);
    expect(syncAppleSubscription).not.toHaveBeenCalled();
  });

  it("503s with apple_not_configured when the feature is dark", async () => {
    appleIapConfig.mockReturnValue(null);
    const res = await post({ transactionId: "123" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code?: string }).code).toBe("apple_not_configured");
  });

  it("400s on a non-numeric transaction id", async () => {
    expect((await post({ transactionId: "abc" })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(syncAppleSubscription).not.toHaveBeenCalled();
  });

  it("passes the AUTHENTICATED user id into the sync (correlation anchor)", async () => {
    const res = await post({ transactionId: "200001" });
    expect(res.status).toBe(200);
    expect(syncAppleSubscription).toHaveBeenCalledWith(env, "200001", { authenticatedUserId: "user-1" });
    expect(await res.json()).toEqual({
      subscription: { plan: "monthly", status: "active", planTier: "plus", billingProvider: "apple" },
    });
    expect(writeAuditLog).toHaveBeenCalled();
  });

  it.each([
    [{ outcome: "not_found" }, 404, "transaction_not_found"],
    [{ outcome: "unknown_product", productId: "x" }, 422, "unknown_product"],
    [{ outcome: "wrong_account" }, 403, "wrong_account"],
    [{ outcome: "family_shared" }, 403, "family_shared"],
    [{ outcome: "provider_conflict", userId: "user-1" }, 409, "provider_conflict"],
  ])("maps sync outcome %o → HTTP %i code %s (stable mobile contract)", async (outcome, status, code) => {
    syncAppleSubscription.mockResolvedValue(outcome);
    const res = await post({ transactionId: "200001" });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { code?: string }).code).toBe(code);
  });

  it("502s with apple_unavailable on an AppleApiError", async () => {
    const { AppleApiError } = jest.requireActual("@/lib/billing/apple/server-api");
    syncAppleSubscription.mockRejectedValue(new AppleApiError("api down", 500));
    const res = await post({ transactionId: "200001" });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { code?: string }).code).toBe("apple_unavailable");
  });

  it("500s with server_error on unexpected failures (no raw message leaked)", async () => {
    syncAppleSubscription.mockRejectedValue(new Error("secret internals"));
    const res = await post({ transactionId: "200001" });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("server_error");
    expect(JSON.stringify(body)).not.toContain("secret internals");
  });
});
