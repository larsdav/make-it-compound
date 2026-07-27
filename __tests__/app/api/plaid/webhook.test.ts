/**
 * Unit tests for POST /api/plaid/webhook.
 *
 * Covers the security-critical contract:
 *   - Missing Plaid-Verification header → 400
 *   - JWT header missing `kid` → 400
 *   - Body hash mismatch (payload tampered after signing) → 400
 *   - Valid signature with Plaid client missing (dev mode) → 200
 *   - Invalid JSON body → 400
 *   - Duplicate payload hash (idempotent) → 200 with duplicate: true
 *   - SYNC_UPDATES_AVAILABLE enqueues to PLAID_QUEUE
 *   - ITEM:ERROR with ITEM_LOGIN_REQUIRED updates plaid_items
 *   - ITEM:PENDING_EXPIRATION flags needs_reauth
 *   - Unknown webhook types don't crash (204 / 200)
 *
 * The `verifyPlaidSignature` function is tested through the route handler
 * because it's not exported — its security invariants are observable only
 * via the HTTP response it produces.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Audit + anomaly: no-op — not under test
jest.mock("@/lib/audit",   () => ({ writeAuditLog: jest.fn() }));
jest.mock("@/lib/anomaly", () => ({ detectPlaidWebhookTamper: jest.fn() }));

// Signature helpers — we expose a controllable mock so we can test:
//   a) "plaid not configured" path (no createPlaidClient) → dev bypass
//   b) full verification path with body hash check
const mockCallPlaid   = jest.fn();
const mockImportJWK   = jest.fn();
const mockJwtVerify   = jest.fn();
const mockCreatePlaid = jest.fn();
const mockValidateResponse = jest.fn();

jest.mock("@/lib/plaid", () => ({
  createPlaidClient: mockCreatePlaid,
  callPlaid:         mockCallPlaid,
}));
jest.mock("jose", () => ({
  importJWK:  mockImportJWK,
  jwtVerify:  mockJwtVerify,
}));
jest.mock("@/lib/validate", () => ({
  validateResponse: mockValidateResponse,
}));

// webhook-events: track recorded calls
let nextEventId = "evt-001";
let isDuplicate = false;
const recordWebhookEvent = jest.fn().mockImplementation(async () => ({
  eventId: nextEventId,
  isDuplicate,
}));
const markEventProcessed = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/queue/webhook-events", () => ({ recordWebhookEvent, markEventProcessed }));

// sha256Hex: predictable
jest.mock("@/lib/crypto", () => ({
  sha256Hex: jest.fn().mockResolvedValue("abc123hash"),
}));

// Schemas: pass-through real validation so envelope parsing still runs
jest.mock("@/schemas/plaid", () => ({ plaidVerificationKeySchema: { parse: (v: unknown) => v } }));
jest.mock("@/schemas/api", () => ({
  plaidWebhookEnvelopeSchema: {
    safeParse: (v: unknown) => {
      const obj = v as Record<string, unknown>;
      if (!obj.webhook_type) {
        // Mirror the real Zod v4 ZodError shape — the route reads
        // `error.issues` to log validation failures.
        return {
          success: false,
          error: { issues: [{ message: "webhook_type is required" }] },
        };
      }
      return {
        success: true,
        data: {
          webhook_type: obj.webhook_type,
          webhook_code: obj.webhook_code ?? null,
          item_id:      obj.item_id ?? null,
        },
      };
    },
  },
}));

jest.mock("@/lib/request", () => ({ getClientIp: () => "1.2.3.4" }));

// ── helpers ──────────────────────────────────────────────────────────────────

async function post(body: string, headers: Record<string, string> = {}) {
  const { POST } = await import("@/app/api/plaid/webhook/route");
  return POST(
    new NextRequest("http://localhost/api/plaid/webhook", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", ...headers },
    })
  );
}

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();

  nextEventId = "evt-001";
  isDuplicate = false;

  // Default: Plaid client NOT configured (dev bypass path)
  mockCreatePlaid.mockImplementation(() => {
    throw new Error("PLAID_CLIENT_ID is not configured");
  });

  recordWebhookEvent.mockImplementation(async () => ({
    eventId: nextEventId,
    isDuplicate,
  }));

  env.PLAID_QUEUE.send = jest.fn().mockResolvedValue(undefined);
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

// ── Signature gate ────────────────────────────────────────────────────────────

describe("Plaid-Verification header enforcement", () => {
  it("returns 400 when Plaid-Verification header is absent", async () => {
    const res = await post(JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-1" }));
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/signature/i);
  });

  it("returns 400 when the JWT has no kid in the header", async () => {
    // createPlaidClient succeeds this time
    mockCreatePlaid.mockReturnValue({});
    const fakeJwt = [
      Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url"), // no kid
      "payload",
      "sig",
    ].join(".");
    const res = await post(
      JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "DEFAULT_UPDATE", item_id: "item-2" }),
      { "plaid-verification": fakeJwt }
    );
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/signature/i);
  });
});

// ── Dev bypass path (Plaid not configured) ───────────────────────────────────

describe("dev bypass — Plaid client not configured", () => {
  it("accepts the request and returns 200 when Plaid SDK is not set up", async () => {
    const payload = JSON.stringify({
      webhook_type: "TRANSACTIONS",
      webhook_code: "SYNC_UPDATES_AVAILABLE",
      item_id: "item-dev",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    const body = await res.json() as { received: boolean };
    expect(body.received).toBe(true);
  });
});

// ── Request body validation ───────────────────────────────────────────────────

describe("payload validation", () => {
  it("returns 400 for malformed JSON", async () => {
    const res = await post("not-json", { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(400);
  });

  it("returns 400 when envelope is missing webhook_type", async () => {
    const res = await post(
      JSON.stringify({ webhook_code: "SYNC_UPDATES_AVAILABLE" }),
      { "plaid-verification": "any.token.here" }
    );
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/invalid webhook payload/i);
  });
});

// ── Idempotency ───────────────────────────────────────────────────────────────

describe("idempotency", () => {
  const dupePayload = JSON.stringify({
    webhook_type: "TRANSACTIONS",
    webhook_code: "SYNC_UPDATES_AVAILABLE",
    item_id: "item-dupe",
  });

  // Status-aware duplicates (2026-07-01 — Plaid twin of the Paddle BILL-2 fix).
  it.each(["processed", "processing", undefined] as const)(
    "returns 200 duplicate:true and does NOT re-enqueue when the prior row is %s",
    async (existingStatus) => {
      isDuplicate = true;
      recordWebhookEvent.mockImplementation(async () => ({
        eventId: nextEventId,
        isDuplicate,
        existingStatus,
      }));
      const res = await post(dupePayload, { "plaid-verification": "any.token.here" });
      expect(res.status).toBe(200);
      const body = await res.json() as { duplicate: boolean };
      expect(body.duplicate).toBe(true);
      // Queue must NOT be called for true duplicates
      expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
    },
  );

  it.each(["failed", "received"] as const)(
    "REPROCESSES (re-enqueues) a redelivery whose prior row is stuck at %s",
    async (existingStatus) => {
      isDuplicate = true;
      recordWebhookEvent.mockImplementation(async () => ({
        eventId: nextEventId,
        isDuplicate,
        existingStatus,
      }));
      const res = await post(dupePayload, { "plaid-verification": "any.token.here" });
      expect(res.status).toBe(200);
      // Falls through the duplicate branch and re-enqueues against the
      // existing row — a transient failure must not become permanent.
      expect(env.PLAID_QUEUE.send).toHaveBeenCalledTimes(1);
    },
  );

  it("acks a dead_letter redelivery without re-enqueueing (operator gave up)", async () => {
    isDuplicate = true;
    recordWebhookEvent.mockImplementation(async () => ({
      eventId: nextEventId,
      isDuplicate,
      existingStatus: "dead_letter",
    }));
    const res = await post(dupePayload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    const body = await res.json() as { duplicate: boolean };
    expect(body.duplicate).toBe(true);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });
});

// ── Queue routing ─────────────────────────────────────────────────────────────

describe("TRANSACTIONS webhook routing", () => {
  const txnCodes = [
    "SYNC_UPDATES_AVAILABLE",
    "INITIAL_UPDATE",
    "HISTORICAL_UPDATE",
    "DEFAULT_UPDATE",
  ] as const;

  for (const code of txnCodes) {
    it(`enqueues to PLAID_QUEUE for TRANSACTIONS:${code}`, async () => {
      const payload = JSON.stringify({
        webhook_type: "TRANSACTIONS",
        webhook_code: code,
        item_id: "item-txn",
      });
      const res = await post(payload, { "plaid-verification": "any.token.here" });
      expect(res.status).toBe(200);
      expect(env.PLAID_QUEUE.send).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "webhook", webhookType: "TRANSACTIONS", webhookCode: code, itemId: "item-txn" })
      );
    });
  }

  it("does NOT enqueue for TRANSACTIONS:TRANSACTIONS_REMOVED (no action needed)", async () => {
    const payload = JSON.stringify({
      webhook_type: "TRANSACTIONS",
      webhook_code: "TRANSACTIONS_REMOVED",
      item_id: "item-removed",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });
});

// ── Terminal-event resolution ────────────────────────────────────────────────
//
// A webhook code we don't hand to PLAID_QUEUE has nobody downstream to resolve
// its webhook_events row. Left at 'received', reenqueueStuckEvents() picks it
// up 30 min later and schedules a full /transactions/sync nothing asked for —
// which is exactly what prod did for every TRANSACTIONS_REMOVED (153),
// RECURRING_TRANSACTIONS_UPDATE (42) and INVESTMENTS_TRANSACTIONS (9)
// delivery from 2026-05-29 to 07-27. These pin the contract: enqueued → the
// consumer owns it; not enqueued → resolve it here.

describe("terminal webhook events are resolved, not left for reconciliation", () => {
  const terminalCases: Array<[string, string]> = [
    ["TRANSACTIONS",             "TRANSACTIONS_REMOVED"],
    ["TRANSACTIONS",             "RECURRING_TRANSACTIONS_UPDATE"],
    ["INVESTMENTS_TRANSACTIONS", "DEFAULT_UPDATE"],
    ["ITEM",                     "LOGIN_REPAIRED"],
    ["ITEM",                     "NEW_ACCOUNTS_AVAILABLE"],
    ["ITEM",                     "WEBHOOK_UPDATE_ACKNOWLEDGED"],
    ["SOMETHING_NEW",            "DEFAULT_UPDATE"],
  ];

  for (const [webhookType, webhookCode] of terminalCases) {
    it(`marks ${webhookType}:${webhookCode} processed without enqueueing`, async () => {
      const payload = JSON.stringify({ webhook_type: webhookType, webhook_code: webhookCode, item_id: "item-1" });
      const res = await post(payload, { "plaid-verification": "any.token.here" });
      expect(res.status).toBe(200);
      expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
      expect(markEventProcessed).toHaveBeenCalledWith("evt-001");
    });
  }

  it("leaves a queued event alone — the consumer resolves it", async () => {
    const payload = JSON.stringify({
      webhook_type: "TRANSACTIONS",
      webhook_code: "SYNC_UPDATES_AVAILABLE",
      item_id: "item-1",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    expect(env.PLAID_QUEUE.send).toHaveBeenCalled();
    expect(markEventProcessed).not.toHaveBeenCalled();
  });

  // The one case reconciliation genuinely exists for: we meant to hand it off
  // and couldn't, so the row must stay 'received' to be retried.
  it("leaves the event unresolved when the queue send FAILS", async () => {
    env.PLAID_QUEUE.send.mockRejectedValueOnce(new Error("queue down"));
    const payload = JSON.stringify({
      webhook_type: "TRANSACTIONS",
      webhook_code: "SYNC_UPDATES_AVAILABLE",
      item_id: "item-1",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    expect(markEventProcessed).not.toHaveBeenCalled();
  });

  it("resolves an event that carries no item_id", async () => {
    const payload = JSON.stringify({ webhook_type: "ITEM", webhook_code: "ERROR" });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    expect(markEventProcessed).toHaveBeenCalledWith("evt-001");
  });
});

// ── ITEM webhook handling ─────────────────────────────────────────────────────

describe("ITEM webhook handling", () => {
  it("flips plaid_items.status to needs_reauth on ITEM_LOGIN_REQUIRED", async () => {
    const payload = JSON.stringify({
      webhook_type: "ITEM",
      webhook_code: "ERROR",
      item_id: "item-error",
      error: { error_code: "ITEM_LOGIN_REQUIRED", error_message: "Login required" },
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    const prepareCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("needs_reauth")
    );
    expect(prepareCall).toBeDefined();
  });

  it("flags needs_reauth on ITEM:PENDING_EXPIRATION", async () => {
    const payload = JSON.stringify({
      webhook_type: "ITEM",
      webhook_code: "PENDING_EXPIRATION",
      item_id: "item-expiring",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    const prepareCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("needs_reauth")
    );
    expect(prepareCall).toBeDefined();
  });

  it("flags needs_reauth on ITEM:USER_PERMISSION_REVOKED", async () => {
    const payload = JSON.stringify({
      webhook_type: "ITEM",
      webhook_code: "USER_PERMISSION_REVOKED",
      item_id: "item-revoked",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    const prepareCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("needs_reauth")
    );
    expect(prepareCall).toBeDefined();
  });

  it("records error but does NOT set needs_reauth for non-LOGIN_REQUIRED error codes", async () => {
    const payload = JSON.stringify({
      webhook_type: "ITEM",
      webhook_code: "ERROR",
      item_id: "item-other-error",
      error: { error_code: "INSTITUTION_DOWN", error_message: "Institution is down" },
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    // Should update last_error but NOT set status = needs_reauth
    const reauthCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("needs_reauth")
    );
    expect(reauthCall).toBeUndefined();
  });
});

// ── Unknown webhook type ──────────────────────────────────────────────────────

describe("unknown webhook types", () => {
  it("returns 200 without crashing for an unrecognised webhook_type", async () => {
    const payload = JSON.stringify({
      webhook_type: "ASSETS",
      webhook_code: "PRODUCT_READY",
      item_id: "item-assets",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
  });
});

// ── HOLDINGS + RECURRING_TRANSACTIONS routing ─────────────────────────────────

describe("HOLDINGS webhook routing", () => {
  for (const code of ["DEFAULT_UPDATE", "HISTORICAL_UPDATE"] as const) {
    it(`enqueues to PLAID_QUEUE for HOLDINGS:${code}`, async () => {
      const payload = JSON.stringify({
        webhook_type: "HOLDINGS",
        webhook_code: code,
        item_id: "item-inv",
      });
      const res = await post(payload, { "plaid-verification": "any.token.here" });
      expect(res.status).toBe(200);
      expect(env.PLAID_QUEUE.send).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "webhook", webhookType: "HOLDINGS", webhookCode: code, itemId: "item-inv" })
      );
    });
  }
});

describe("RECURRING_TRANSACTIONS webhook routing", () => {
  for (const code of ["DEFAULT_UPDATE", "HISTORICAL_UPDATE"] as const) {
    it(`enqueues to PLAID_QUEUE for RECURRING_TRANSACTIONS:${code}`, async () => {
      const payload = JSON.stringify({
        webhook_type: "RECURRING_TRANSACTIONS",
        webhook_code: code,
        item_id: "item-rec",
      });
      const res = await post(payload, { "plaid-verification": "any.token.here" });
      expect(res.status).toBe(200);
      expect(env.PLAID_QUEUE.send).toHaveBeenCalledWith(
        expect.objectContaining({ webhookType: "RECURRING_TRANSACTIONS", webhookCode: code, itemId: "item-rec" })
      );
    });
  }
});

// ── Full signature verification (Plaid client configured) ────────────────────
//
// With createPlaidClient succeeding, the route fetches the JWK for the
// token's kid, verifies the JWT with maxTokenAge (the replay window), and
// compares the signed request_body_sha256 against the actual body hash.

function tokenWithKid(kid = "key-1"): string {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid })).toString("base64url");
  return [header, "payload", "sig"].join(".");
}

function configureFullVerification(opts: { claimedHash?: string } = {}) {
  mockCreatePlaid.mockReturnValue({
    webhookVerificationKeyGet: jest.fn(),
  });
  mockCallPlaid.mockImplementation(async () => ({
    data: { key: { alg: "ES256", kty: "EC" } },
  }));
  mockValidateResponse.mockImplementation((data: unknown) => data);
  mockImportJWK.mockResolvedValue("imported-public-key");
  mockJwtVerify.mockResolvedValue({
    // sha256Hex is mocked to "abc123hash", so this matches by default.
    payload: { request_body_sha256: opts.claimedHash ?? "abc123hash" },
  });
}

describe("full signature verification path", () => {
  const validBody = JSON.stringify({
    webhook_type: "TRANSACTIONS",
    webhook_code: "SYNC_UPDATES_AVAILABLE",
    item_id: "item-verified",
  });

  it("accepts a verified JWT whose signed body hash matches and enqueues", async () => {
    configureFullVerification();
    const res = await post(validBody, { "plaid-verification": tokenWithKid() });
    expect(res.status).toBe(200);
    expect(env.PLAID_QUEUE.send).toHaveBeenCalled();
    // Replay window: tokens older than 5 minutes must be rejected by jose.
    expect(mockJwtVerify).toHaveBeenCalledWith(
      tokenWithKid(),
      "imported-public-key",
      { maxTokenAge: "5 minutes" },
    );
  });

  it("rejects (400) when the signed body hash does not match the payload — tamper", async () => {
    configureFullVerification({ claimedHash: "hash-of-a-different-body" });
    const res = await post(validBody, { "plaid-verification": tokenWithKid() });
    expect(res.status).toBe(400);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });

  it("rejects (400) a stale token — jose maxTokenAge failure (replay attack)", async () => {
    configureFullVerification();
    mockJwtVerify.mockRejectedValue(new Error('"iat" claim timestamp check failed (too far in the past)'));
    const res = await post(validBody, { "plaid-verification": tokenWithKid() });
    expect(res.status).toBe(400);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });

  it("rejects (400) when the JWK fetch for the kid fails", async () => {
    configureFullVerification();
    mockCallPlaid.mockRejectedValue(new Error("plaid 500"));
    const res = await post(validBody, { "plaid-verification": tokenWithKid() });
    expect(res.status).toBe(400);
  });
});

// ── JWK caching (2026-07-10: avoid a Plaid API call on every delivery) ───────
//
// jest.resetModules() in beforeEach gives every `it` a fresh module registry
// (and therefore a fresh, empty lib/plaid/webhook-jwk-cache.ts Map) — so
// caching is only observable ACROSS multiple post() calls within a single
// `it`, which is exactly what these tests do.

describe("webhook-verification key caching", () => {
  it("fetches the key once and reuses it for a second delivery with the same kid", async () => {
    configureFullVerification();
    const token = tokenWithKid("kid-cache-1");
    const body1 = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-cache-a" });
    const body2 = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-cache-b" });

    const res1 = await post(body1, { "plaid-verification": token });
    expect(res1.status).toBe(200);
    expect(mockCallPlaid).toHaveBeenCalledTimes(1);

    const res2 = await post(body2, { "plaid-verification": token });
    expect(res2.status).toBe(200);
    // Second delivery with the SAME kid reuses the cached key — no second
    // /webhook_verification_key/get call.
    expect(mockCallPlaid).toHaveBeenCalledTimes(1);
  });

  it("refetches once when a cached key fails signature verification (rotation edge), then succeeds", async () => {
    configureFullVerification();
    const token = tokenWithKid("kid-rotate-1");
    const body1 = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-rotate-a" });
    await post(body1, { "plaid-verification": token });
    expect(mockCallPlaid).toHaveBeenCalledTimes(1); // key now cached for kid-rotate-1

    // Simulate a rotated key: the cached key fails verification once, the
    // refetched key succeeds.
    mockJwtVerify
      .mockRejectedValueOnce(new Error("signature mismatch"))
      .mockResolvedValueOnce({ payload: { request_body_sha256: "abc123hash" } });

    const body2 = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-rotate-b" });
    const res2 = await post(body2, { "plaid-verification": token });
    expect(res2.status).toBe(200);
    // One refetch after the cached key failed verification.
    expect(mockCallPlaid).toHaveBeenCalledTimes(2);
    expect(env.PLAID_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "item-rotate-b" }),
    );
  });

  it("rejects (400) when both the cached key AND the refetched key fail verification", async () => {
    configureFullVerification();
    const token = tokenWithKid("kid-rotate-2");
    const body1 = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-rotate-c" });
    await post(body1, { "plaid-verification": token });
    expect(mockCallPlaid).toHaveBeenCalledTimes(1);

    mockJwtVerify.mockRejectedValue(new Error("signature mismatch — permanently bad"));

    const body2 = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-rotate-d" });
    const res2 = await post(body2, { "plaid-verification": token });
    expect(res2.status).toBe(400);
    // Exactly one refetch attempt — not an infinite retry loop.
    expect(mockCallPlaid).toHaveBeenCalledTimes(2);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "item-rotate-d" }),
    );
  });

  it("does not share a cached key across different kids", async () => {
    configureFullVerification();
    const tokenA = tokenWithKid("kid-a");
    const tokenB = tokenWithKid("kid-b");
    const bodyA = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-kid-a" });
    const bodyB = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-kid-b" });

    await post(bodyA, { "plaid-verification": tokenA });
    expect(mockCallPlaid).toHaveBeenCalledTimes(1);

    await post(bodyB, { "plaid-verification": tokenB });
    // A different kid is a cache miss — its own fetch, independent of kid-a.
    expect(mockCallPlaid).toHaveBeenCalledTimes(2);
  });
});

// ── Production fail-closed ────────────────────────────────────────────────────

describe("deployed-worker fail-closed when Plaid client is unavailable (SEC-1)", () => {
  const procEnv = process.env as Record<string, string | undefined>;
  const ORIGINAL_ENVIRONMENT = procEnv.ENVIRONMENT;

  afterEach(() => {
    // `process.env.X = undefined` coerces to the STRING "undefined" (truthy),
    // which would leak the fail-closed gate into later tests — delete instead.
    if (ORIGINAL_ENVIRONMENT === undefined) delete procEnv.ENVIRONMENT;
    else procEnv.ENVIRONMENT = ORIGINAL_ENVIRONMENT;
  });

  // createPlaidClient throws (default beforeEach state). Any DEPLOYED worker must
  // fail closed — an unverified webhook can flip plaid_items state. The gate keys
  // on ENVIRONMENT (set on every deployed worker), NOT NODE_ENV.
  const unsignedBody = JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-x" });

  it("rejects (400) instead of bypassing verification on the prod worker", async () => {
    procEnv.ENVIRONMENT = "production";
    const res = await post(unsignedBody, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(400);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });

  it("also fails closed on the deployed DEV worker (ENVIRONMENT=development)", async () => {
    // The deployed dev worker is an OpenNext prod build (NODE_ENV=production) but
    // ENVIRONMENT=development. The old NODE_ENV gate failed OPEN here — an
    // unsigned webhook could flip plaid_items state on the dev worker.
    procEnv.ENVIRONMENT = "development";
    const res = await post(unsignedBody, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(400);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });
});

// ── Storage failure ───────────────────────────────────────────────────────────

describe("webhook_events storage failure", () => {
  it("returns 500 (not 200) so Plaid redelivers when the event can't be recorded", async () => {
    recordWebhookEvent.mockRejectedValue(new Error("D1 unavailable"));
    const res = await post(
      JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-x" }),
      { "plaid-verification": "any.token.here" },
    );
    expect(res.status).toBe(500);
    expect(env.PLAID_QUEUE.send).not.toHaveBeenCalled();
  });
});

// ── Queue resilience ──────────────────────────────────────────────────────────

describe("queue send failure", () => {
  it("still returns 200 — the event is recorded and reconcilable, never re-signalled as failure to Plaid", async () => {
    env.PLAID_QUEUE.send = jest.fn().mockRejectedValue(new Error("queue down"));
    const res = await post(
      JSON.stringify({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-q" }),
      { "plaid-verification": "any.token.here" },
    );
    expect(res.status).toBe(200);
  });
});
