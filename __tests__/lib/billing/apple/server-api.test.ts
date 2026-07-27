/**
 * App Store Server API client — fetch is mocked; JWT minting is stubbed.
 * Pins the two behaviors a re-rejection would hinge on: the env fallback on
 * transaction-not-found (App Review buys in sandbox against the prod app)
 * and the JWS payload normalization the sync writer consumes.
 */

jest.mock("@/lib/billing/apple/jwt", () => ({
  appleApiJwt: jest.fn().mockResolvedValue("test-token"),
}));

import {
  fetchAppleSubscriptionState,
  decodeJwsPayload,
  AppleApiError,
  type AppleIapConfig,
} from "@/lib/billing/apple/server-api";

const cfg: AppleIapConfig = {
  issuerId: "i",
  keyId: "k",
  privateKeyPem: "pem",
  bundleId: "com.makeitcompound.app",
  primaryEnv: "production",
};

function b64url(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const jws = (payload: unknown) => `${b64url({ alg: "ES256" })}.${b64url(payload)}.sig`;

function statusesBody(opts: {
  environment?: string;
  status?: number;
  txn?: Record<string, unknown>;
  renewal?: Record<string, unknown> | null;
}) {
  return {
    environment: opts.environment ?? "Production",
    data: [
      {
        subscriptionGroupIdentifier: "group1",
        lastTransactions: [
          {
            status: opts.status ?? 1,
            originalTransactionId: (opts.txn?.originalTransactionId as string) ?? "100001",
            signedTransactionInfo: jws({
              originalTransactionId: "100001",
              productId: "com.makeitcompound.app.base.monthly",
              expiresDate: 1800000000000,
              appAccountToken: "user-uuid-1",
              inAppOwnershipType: "PURCHASED",
              ...opts.txn,
            }),
            ...(opts.renewal === null
              ? {}
              : { signedRenewalInfo: jws({ autoRenewStatus: 1, ...opts.renewal }) }),
          },
        ],
      },
    ],
  };
}

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe("decodeJwsPayload", () => {
  it("decodes a JWS payload segment without verification", () => {
    expect(decodeJwsPayload<{ a: number }>(jws({ a: 1 }))).toEqual({ a: 1 });
  });
  it("returns null for malformed input", () => {
    expect(decodeJwsPayload("nope")).toBeNull();
    expect(decodeJwsPayload("a.b")).toBeNull();
    expect(decodeJwsPayload("a.!!!.c")).toBeNull();
  });
});

describe("fetchAppleSubscriptionState", () => {
  it("normalizes the happy path from the primary environment", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(statusesBody({})), { status: 200 }));

    const state = await fetchAppleSubscriptionState(cfg, "100001");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.storekit.itunes.apple.com");
    expect(String(fetchMock.mock.calls[0][0])).toContain("/inApps/v1/subscriptions/100001");
    expect(state).toMatchObject({
      environment: "Production",
      originalTransactionId: "100001",
      productId: "com.makeitcompound.app.base.monthly",
      status: 1,
      expiresDateMs: 1800000000000,
      appAccountToken: "user-uuid-1",
      ownershipType: "PURCHASED",
      autoRenewStatus: 1,
    });
  });

  it("falls back to the OTHER environment on 404 (App Review sandbox purchases)", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("{}", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(statusesBody({ environment: "Sandbox" })), { status: 200 }),
      );

    const state = await fetchAppleSubscriptionState(cfg, "100001");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("api.storekit-sandbox.itunes.apple.com");
    expect(state?.environment).toBe("Sandbox");
  });

  it("returns null when the transaction exists in NEITHER environment", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("{}", { status: 404 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect(await fetchAppleSubscriptionState(cfg, "999")).toBeNull();
  });

  it("falls back on a production 401 too (pre-release production gating, observed live 2026-07-27)", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ errorCode: 4010000 }), { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(statusesBody({ environment: "Sandbox" })), { status: 200 }),
      );
    const state = await fetchAppleSubscriptionState(cfg, "100001");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(state?.environment).toBe("Sandbox");
  });

  it("throws the PRIMARY's error when both environments fail hard", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ errorCode: 4010000 }), { status: 401 }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await expect(fetchAppleSubscriptionState(cfg, "1")).rejects.toMatchObject({
      name: "AppleApiError",
      status: 401,
      apiErrorCode: 4010000,
    });
    expect(new AppleApiError("x", 500)).toBeInstanceOf(Error);
  });

  it("throws (not null) when the primary hard-fails and the fallback doesn't know the transaction", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }));
    await expect(fetchAppleSubscriptionState(cfg, "1")).rejects.toMatchObject({
      name: "AppleApiError",
      status: 401,
    });
  });

  it("picks the transaction with the LATEST expiry when a group carries several", async () => {
    const body = {
      environment: "Production",
      data: [
        {
          lastTransactions: [
            {
              status: 2,
              originalTransactionId: "old",
              signedTransactionInfo: jws({
                originalTransactionId: "old",
                productId: "com.makeitcompound.app.base.monthly",
                expiresDate: 1000,
              }),
            },
            {
              status: 1,
              originalTransactionId: "new",
              signedTransactionInfo: jws({
                originalTransactionId: "new",
                productId: "com.makeitcompound.app.plus.monthly",
                expiresDate: 2000,
              }),
            },
          ],
        },
      ],
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200 }));
    const state = await fetchAppleSubscriptionState(cfg, "new");
    expect(state?.originalTransactionId).toBe("new");
    expect(state?.productId).toBe("com.makeitcompound.app.plus.monthly");
  });
});
