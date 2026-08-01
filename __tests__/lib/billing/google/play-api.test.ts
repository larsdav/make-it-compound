/**
 * Play Developer API client — config gating, state normalization, the
 * not-found mapping, and the acknowledge call's idempotency contract.
 * (The trust model itself — hints never written, truth re-fetched — is
 * pinned in sync.test.ts.)
 */

const mintAndroidPublisherToken = jest.fn().mockResolvedValue("tok-1");
jest.mock("@/lib/billing/google/service-account", () => {
  const actual = jest.requireActual("@/lib/billing/google/service-account");
  return {
    ...actual,
    mintAndroidPublisherToken: (...a: unknown[]) => mintAndroidPublisherToken(...a),
  };
});

import {
  googlePlayConfig,
  fetchGoogleSubscriptionState,
  acknowledgeGooglePurchase,
  GoogleApiError,
  type GooglePlayConfig,
} from "@/lib/billing/google/play-api";

const SA_JSON = JSON.stringify({
  client_email: "play@x.iam.gserviceaccount.com",
  private_key:  "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
});

const cfg: GooglePlayConfig = {
  serviceAccount: { client_email: "play@x.iam.gserviceaccount.com", private_key: "p", token_uri: "t" },
  packageName:    "com.makeitcompound.app",
  rtdnAudience:   null,
};

const fetchMock = jest.fn();
global.fetch = fetchMock as never;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  jest.clearAllMocks();
  mintAndroidPublisherToken.mockResolvedValue("tok-1");
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  delete process.env.GOOGLE_PLAY_PACKAGE_NAME;
  delete process.env.GOOGLE_PLAY_RTDN_AUDIENCE;
});

describe("googlePlayConfig", () => {
  it("is null when the service-account secret is unset (feature dark)", () => {
    expect(googlePlayConfig()).toBeNull();
  });

  it("is null (not a throw) when the secret is garbage", () => {
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = "not-json-not-base64!!!";
    expect(googlePlayConfig()).toBeNull();
  });

  it("parses the secret and defaults the package name", () => {
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = SA_JSON;
    const parsed = googlePlayConfig();
    expect(parsed?.packageName).toBe("com.makeitcompound.app");
    expect(parsed?.serviceAccount.client_email).toBe("play@x.iam.gserviceaccount.com");
    expect(parsed?.rtdnAudience).toBeNull();
  });

  it("honors GOOGLE_PLAY_PACKAGE_NAME + GOOGLE_PLAY_RTDN_AUDIENCE", () => {
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = SA_JSON;
    process.env.GOOGLE_PLAY_PACKAGE_NAME = "com.other.app";
    process.env.GOOGLE_PLAY_RTDN_AUDIENCE = "https://x/api/webhooks/google-play";
    const parsed = googlePlayConfig();
    expect(parsed?.packageName).toBe("com.other.app");
    expect(parsed?.rtdnAudience).toBe("https://x/api/webhooks/google-play");
  });
});

describe("fetchGoogleSubscriptionState", () => {
  it("normalizes a subscriptionsv2 response (latest-expiry line item wins)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        subscriptionState:    "SUBSCRIPTION_STATE_ACTIVE",
        startTime:            "2026-08-01T10:00:00Z",
        acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "user-1" },
        lineItems: [
          { productId: "base", expiryTime: "2026-08-10T10:00:00Z", offerDetails: { basePlanId: "monthly" }, autoRenewingPlan: { autoRenewEnabled: true } },
          { productId: "plus", expiryTime: "2026-09-01T10:00:00Z", offerDetails: { basePlanId: "annual"  }, autoRenewingPlan: { autoRenewEnabled: true } },
        ],
      }),
    );
    const state = await fetchGoogleSubscriptionState(cfg, "tok");
    expect(state).toMatchObject({
      purchaseToken:        "tok",
      subscriptionState:    "SUBSCRIPTION_STATE_ACTIVE",
      productId:            "plus",
      basePlanId:           "annual",
      autoRenewEnabled:     true,
      obfuscatedAccountId:  "user-1",
      acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
      isTestPurchase:       false,
    });
    expect(state?.expiryTimeMs).toBe(Date.parse("2026-09-01T10:00:00Z"));
    // Authenticated with the minted SA token.
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-1");
  });

  it.each([404, 410, 400])("maps %i to null (token unknown/invalid)", async (status) => {
    fetchMock.mockResolvedValue(jsonResponse(status, { error: { code: status } }));
    expect(await fetchGoogleSubscriptionState(cfg, "tok")).toBeNull();
  });

  it("throws GoogleApiError on 5xx", async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: { code: 503 } }));
    await expect(fetchGoogleSubscriptionState(cfg, "tok")).rejects.toThrow(GoogleApiError);
  });

  it("retries ONCE with a fresh token on 401", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(200, { subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", lineItems: [] }));
    const state = await fetchGoogleSubscriptionState(cfg, "tok");
    expect(state?.subscriptionState).toBe("SUBSCRIPTION_STATE_ACTIVE");
    expect(mintAndroidPublisherToken).toHaveBeenCalledTimes(2);
    expect(mintAndroidPublisherToken.mock.calls[1][1]).toEqual({ forceRefresh: true });
  });

  it("flags license-tester purchases", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", testPurchase: {}, lineItems: [] }),
    );
    expect((await fetchGoogleSubscriptionState(cfg, "tok"))?.isTestPurchase).toBe(true);
  });
});

describe("acknowledgeGooglePurchase", () => {
  it("POSTs the v1 acknowledge and reports success", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await acknowledgeGooglePurchase(cfg, "plus", "tok")).toBe("acknowledged");
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("/purchases/subscriptions/plus/tokens/tok:acknowledge");
  });

  it("treats a 400 (already acknowledged / race lost) as success", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: { message: "already acknowledged" } }));
    expect(await acknowledgeGooglePurchase(cfg, "plus", "tok")).toBe("already");
  });

  it("throws on auth/5xx failures so the caller can surface the miss", async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, {}));
    await expect(acknowledgeGooglePurchase(cfg, "plus", "tok")).rejects.toThrow(GoogleApiError);
  });
});
