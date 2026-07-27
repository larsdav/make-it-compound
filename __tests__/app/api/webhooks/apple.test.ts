/**
 * POST /api/webhooks/apple — route-level tests.
 *
 * The sync writer is mocked (its D1 behavior is pinned in
 * __tests__/lib/billing/apple/sync.test.ts); this suite covers the route's
 * own duties: config gate, hint decoding (real code against crafted JWS
 * bodies), TEST notifications, the status-aware webhook_events dedup
 * branches, and failure marking.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Real decodeJwsPayload (notifications.ts depends on it); config stubbed.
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

function b64url(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const jws = (payload: unknown) => `${b64url({ alg: "ES256" })}.${b64url(payload)}.sig`;

function notificationBody(opts: {
  uuid?: string;
  type?: string;
  subtype?: string;
  otid?: string | null;
} = {}): string {
  const data =
    opts.otid === null
      ? {}
      : { signedTransactionInfo: jws({ originalTransactionId: opts.otid ?? "300001" }) };
  return JSON.stringify({
    signedPayload: jws({
      notificationUUID: opts.uuid ?? "uuid-1",
      notificationType: opts.type ?? "DID_RENEW",
      ...(opts.subtype ? { subtype: opts.subtype } : {}),
      data,
    }),
  });
}

function buildRequest(body: string) {
  return new NextRequest("http://localhost/api/webhooks/apple", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json" },
  });
}

async function post(body: string) {
  const { POST } = await import("@/app/api/webhooks/apple/route");
  return POST(buildRequest(body));
}

/** SQL strings prepared against DB_AUDIT (webhook_events lives there). */
const auditSql = () => (env.DB_AUDIT.prepare as jest.Mock).mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  jest.clearAllMocks();
  appleIapConfig.mockReturnValue({ issuerId: "i", keyId: "k", privateKeyPem: "p", bundleId: "b", primaryEnv: "sandbox" });
  syncAppleSubscription.mockResolvedValue({ outcome: "written", userId: "u1", status: "active", plan: "monthly", tier: "base", created: false });
  // Fresh insert by default (recordWebhookEvent sees changes=1).
  env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_AUDIT._stmt.first.mockResolvedValue(null);
});

describe("POST /api/webhooks/apple", () => {
  it("503s when the Apple IAP config is absent (feature dark)", async () => {
    appleIapConfig.mockReturnValue(null);
    const res = await post(notificationBody());
    expect(res.status).toBe(503);
    expect(syncAppleSubscription).not.toHaveBeenCalled();
  });

  it("400s on a malformed body", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ signedPayload: 42 }))).status).toBe(400);
    expect((await post(JSON.stringify({ signedPayload: "a.!!!.c" }))).status).toBe(400);
    expect(syncAppleSubscription).not.toHaveBeenCalled();
  });

  it("processes a data notification: records, syncs by transaction id, marks processed", async () => {
    const res = await post(notificationBody({ otid: "300001", type: "DID_RENEW" }));
    expect(res.status).toBe(200);
    expect(syncAppleSubscription).toHaveBeenCalledWith(env, "300001");
    expect(auditSql().some((s) => s.includes("INSERT INTO webhook_events"))).toBe(true);
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(true);
    expect(writeAuditLog).toHaveBeenCalled();
  });

  it("acks a TEST notification without syncing", async () => {
    const res = await post(notificationBody({ type: "TEST", otid: null }));
    expect(res.status).toBe(200);
    expect(syncAppleSubscription).not.toHaveBeenCalled();
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(true);
  });

  it("short-circuits a duplicate whose prior delivery was processed", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValue({ id: "row-1", status: "processed" });
    const res = await post(notificationBody());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(syncAppleSubscription).not.toHaveBeenCalled();
  });

  it("REPROCESSES a duplicate whose prior delivery failed", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValue({ id: "row-1", status: "failed" });
    const res = await post(notificationBody({ otid: "300002" }));
    expect(res.status).toBe(200);
    expect(syncAppleSubscription).toHaveBeenCalledWith(env, "300002");
  });

  it("acks a dead_letter duplicate without reprocessing", async () => {
    env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    env.DB_AUDIT._stmt.first.mockResolvedValue({ id: "row-1", status: "dead_letter" });
    const res = await post(notificationBody());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(syncAppleSubscription).not.toHaveBeenCalled();
  });

  it("marks the event failed + 500s when the sync throws (Apple retries)", async () => {
    syncAppleSubscription.mockRejectedValue(new Error("boom"));
    const res = await post(notificationBody());
    expect(res.status).toBe(500);
    expect(auditSql().some((s) => s.includes("status = 'failed'"))).toBe(true);
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(false);
  });

  it("acks a benign non-written outcome as processed (sync already alerted)", async () => {
    syncAppleSubscription.mockResolvedValue({ outcome: "unmatched", originalTransactionId: "300001" });
    const res = await post(notificationBody());
    expect(res.status).toBe(200);
    expect(auditSql().some((s) => s.includes("status = 'processed'"))).toBe(true);
  });
});
