/**
 * POST /api/webhooks/google-play — route-level tests.
 *
 * The sync writer is mocked (its D1 behavior is pinned in
 * __tests__/lib/billing/google/sync.test.ts); this suite covers the route's
 * own duties: config gate, Pub/Sub OIDC verification, envelope/base64
 * decoding, package-name filtering, TEST notifications, the status-aware
 * webhook_events dedup branches, failure marking — and the ack contract
 * (a written-but-unacknowledged purchase FAILS the event so Pub/Sub
 * redelivery retries the acknowledge).
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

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

const jwtVerify = jest.fn();
jest.mock("jose", () => ({
  jwtVerify: (...a: unknown[]) => jwtVerify(...a),
  createRemoteJWKSet: jest.fn(() => "jwks"),
}));

const PKG = "com.makeitcompound.app";

function cfgOf(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    serviceAccount: { client_email: "sa@x", private_key: "p", token_uri: "t" },
    packageName:    PKG,
    rtdnAudience:   null,
    ...overrides,
  };
}

function envelope(notification: unknown, opts: { messageId?: string } = {}): string {
  return JSON.stringify({
    message: {
      data:        btoa(JSON.stringify(notification)),
      messageId:   opts.messageId ?? "msg-1",
      publishTime: "2026-08-01T00:00:00Z",
    },
    subscription: "projects/make-it-compound/subscriptions/rtdn-push",
  });
}

function subscriptionNotification(opts: { type?: number; token?: string; packageName?: string } = {}) {
  return {
    version:         "1.0",
    packageName:     opts.packageName ?? PKG,
    eventTimeMillis: "1785600000000",
    subscriptionNotification: {
      version:          "1.0",
      notificationType: opts.type ?? 4,
      purchaseToken:    opts.token ?? "gp-token-1",
      subscriptionId:   "plus",
    },
  };
}

function buildRequest(body: string, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/webhooks/google-play", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

async function post(body: string, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/webhooks/google-play/route");
  return POST(buildRequest(body, headers));
}

/** SQL strings prepared against DB_AUDIT (webhook_events lives there). */
const auditSql = () => (env.DB_AUDIT.prepare as jest.Mock).mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  jest.clearAllMocks();
  googlePlayConfig.mockReturnValue(cfgOf());
  syncGoogleSubscription.mockResolvedValue({
    outcome: "written", userId: "u1", status: "active", plan: "monthly", tier: "plus", created: false, acknowledged: true,
  });
  env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_AUDIT._stmt.first.mockResolvedValue(null);
});

describe("POST /api/webhooks/google-play", () => {
  it("503s when the Play config is absent (feature dark)", async () => {
    googlePlayConfig.mockReturnValue(null);
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(503);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("401s a delivery without a bearer token when an OIDC audience is configured", async () => {
    googlePlayConfig.mockReturnValue(cfgOf({ rtdnAudience: "https://x/api/webhooks/google-play" }));
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(401);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("401s a delivery whose OIDC token fails verification", async () => {
    googlePlayConfig.mockReturnValue(cfgOf({ rtdnAudience: "https://x/api/webhooks/google-play" }));
    jwtVerify.mockRejectedValue(new Error("bad aud"));
    const res = await post(envelope(subscriptionNotification()), { authorization: "Bearer forged" });
    expect(res.status).toBe(401);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("accepts a delivery with a valid OIDC token (issuer + audience pinned)", async () => {
    googlePlayConfig.mockReturnValue(cfgOf({ rtdnAudience: "https://x/api/webhooks/google-play" }));
    jwtVerify.mockResolvedValue({ payload: {} });
    const res = await post(envelope(subscriptionNotification()), { authorization: "Bearer good" });
    expect(res.status).toBe(200);
    expect(jwtVerify).toHaveBeenCalledWith("good", "jwks", {
      issuer:   ["accounts.google.com", "https://accounts.google.com"],
      audience: "https://x/api/webhooks/google-play",
    });
    expect(syncGoogleSubscription).toHaveBeenCalledWith(env, "gp-token-1");
  });

  it("400s on a malformed envelope", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ nope: true }))).status).toBe(400);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("acks-and-drops undecodable message data (redelivery would never succeed)", async () => {
    const res = await post(JSON.stringify({ message: { data: "!!!not-base64-json!!!", messageId: "m" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ dropped: true });
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("acks-and-drops a notification for someone else's package", async () => {
    const res = await post(envelope(subscriptionNotification({ packageName: "com.evil.other" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ dropped: true });
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("processes a subscription notification: records, syncs by token, marks processed", async () => {
    const res = await post(envelope(subscriptionNotification({ type: 2, token: "gp-token-2" })));
    expect(res.status).toBe(200);
    expect(syncGoogleSubscription).toHaveBeenCalledWith(env, "gp-token-2");
    expect(auditSql().some((s) => s.includes("INSERT INTO webhook_events"))).toBe(true);
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(true);
    expect(writeAuditLog).toHaveBeenCalled();
  });

  it("acks the Play Console test notification without syncing", async () => {
    const res = await post(envelope({ version: "1.0", packageName: PKG, testNotification: { version: "1.0" } }));
    expect(res.status).toBe(200);
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(true);
  });

  it("short-circuits a duplicate whose prior delivery was processed", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValue({ id: "row-1", status: "processed" });
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("REPROCESSES a duplicate whose prior delivery failed", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValue({ id: "row-1", status: "failed" });
    const res = await post(envelope(subscriptionNotification({ token: "gp-token-3" })));
    expect(res.status).toBe(200);
    expect(syncGoogleSubscription).toHaveBeenCalledWith(env, "gp-token-3");
  });

  it("acks a dead_letter duplicate without reprocessing", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValue({ id: "row-1", status: "dead_letter" });
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(syncGoogleSubscription).not.toHaveBeenCalled();
  });

  it("marks the event failed + 500s when the sync throws (Pub/Sub retries)", async () => {
    syncGoogleSubscription.mockRejectedValue(new Error("boom"));
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(500);
    expect(auditSql().some((s) => s.includes("status = 'failed'"))).toBe(true);
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(false);
  });

  it("FAILS the event when the purchase was written but NOT acknowledged (ack retry via redelivery)", async () => {
    syncGoogleSubscription.mockResolvedValue({
      outcome: "written", userId: "u1", status: "active", plan: "monthly", tier: "plus", created: true, acknowledged: false,
    });
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(500);
    expect(auditSql().some((s) => s.includes("status = 'failed'"))).toBe(true);
  });

  it("acks a benign non-written outcome as processed (sync already alerted)", async () => {
    syncGoogleSubscription.mockResolvedValue({ outcome: "unmatched", purchaseToken: "gp-token-1" });
    const res = await post(envelope(subscriptionNotification()));
    expect(res.status).toBe(200);
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(true);
  });

  it("syncs a VOIDED_PURCHASE notification by its token (refund → truth re-fetch)", async () => {
    const res = await post(envelope({
      version: "1.0",
      packageName: PKG,
      voidedPurchaseNotification: { purchaseToken: "gp-token-void", orderId: "GPA.1", productType: 1 },
    }));
    expect(res.status).toBe(200);
    expect(syncGoogleSubscription).toHaveBeenCalledWith(env, "gp-token-void");
  });
});
