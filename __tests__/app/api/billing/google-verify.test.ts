/**
 * POST /api/billing/google/verify — route-level tests: auth, body
 * validation, outcome → stable-code mapping (the mobile contract; shared
 * codes with the Apple route where semantics match), and GoogleApiError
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

const googlePlayConfig = jest.fn();
jest.mock("@/lib/billing/google/play-api", () => {
  const actual = jest.requireActual("@/lib/billing/google/play-api");
  return { ...actual, googlePlayConfig: (...a: unknown[]) => googlePlayConfig(...a) };
});

const syncGoogleSubscription = jest.fn();
jest.mock("@/lib/billing/google/sync", () => ({
  syncGoogleSubscription: (...a: unknown[]) => syncGoogleSubscription(...a),
}));

const writeAuditLog = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ writeAuditLog: (...a: unknown[]) => writeAuditLog(...a) }));

const TOKEN = "gp-token-abcdef-0123456789";

function buildRequest(body: unknown) {
  return new NextRequest("http://localhost/api/billing/google/verify", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

async function post(body: unknown) {
  const { POST } = await import("@/app/api/billing/google/verify/route");
  return POST(buildRequest(body));
}

beforeEach(() => {
  jest.clearAllMocks();
  getApiUser.mockResolvedValue({ id: "user-1", email: "u@example.com" });
  googlePlayConfig.mockReturnValue({
    serviceAccount: { client_email: "sa@x", private_key: "p", token_uri: "t" },
    packageName:    "com.makeitcompound.app",
    rtdnAudience:   null,
  });
  syncGoogleSubscription.mockResolvedValue({
    outcome: "written", userId: "user-1", status: "active", plan: "monthly", tier: "plus", created: true, acknowledged: true,
  });
});

describe("POST /api/billing/google/verify", () => {
  it("401s without an authenticated user", async () => {
    getApiUser.mockResolvedValue(null);
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(401);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("503s with google_not_configured when the feature is dark", async () => {
    googlePlayConfig.mockReturnValue(null);
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code?: string }).code).toBe("google_not_configured");
  });

  it("400s on a malformed purchase token", async () => {
    expect((await post({ purchaseToken: "short" })).status).toBe(400);
    expect((await post({ purchaseToken: "bad token with spaces and a very long tail!" })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("passes the AUTHENTICATED user id into the sync (correlation anchor)", async () => {
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(200);
    expect(syncGoogleSubscription).toHaveBeenCalledWith(env, TOKEN, { authenticatedUserId: "user-1" });
    expect(await res.json()).toEqual({
      subscription: { plan: "monthly", status: "active", planTier: "plus", billingProvider: "google" },
    });
    expect(writeAuditLog).toHaveBeenCalled();
  });

  it("succeeds even when the ack failed (entitlement granted; RTDN retries the ack)", async () => {
    syncGoogleSubscription.mockResolvedValue({
      outcome: "written", userId: "user-1", status: "active", plan: "annual", tier: "base", created: true, acknowledged: false,
    });
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(200);
  });

  it.each([
    [{ outcome: "not_found" }, 404, "transaction_not_found"],
    [{ outcome: "pending" }, 409, "purchase_pending"],
    [{ outcome: "unknown_product", productId: "x", basePlanId: "y" }, 422, "unknown_product"],
    [{ outcome: "wrong_account" }, 403, "wrong_account"],
    [{ outcome: "provider_conflict", userId: "user-1" }, 409, "provider_conflict"],
  ])("maps sync outcome %o → HTTP %i code %s (stable mobile contract)", async (outcome, status, code) => {
    syncGoogleSubscription.mockResolvedValue(outcome);
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { code?: string }).code).toBe(code);
  });

  it("502s with google_unavailable on a GoogleApiError", async () => {
    const { GoogleApiError } = jest.requireActual("@/lib/billing/google/play-api");
    syncGoogleSubscription.mockRejectedValue(new GoogleApiError("api down", 500));
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { code?: string }).code).toBe("google_unavailable");
  });

  it("500s with server_error on unexpected failures (no raw message leaked)", async () => {
    syncGoogleSubscription.mockRejectedValue(new Error("secret internals"));
    const res = await post({ purchaseToken: TOKEN });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("server_error");
    expect(JSON.stringify(body)).not.toContain("secret internals");
  });
});
