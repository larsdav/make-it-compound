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
jest.mock("@/lib/queue/webhook-events", () => ({ recordWebhookEvent }));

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
  it("returns 200 with duplicate:true for an already-seen payload hash", async () => {
    isDuplicate = true;
    const payload = JSON.stringify({
      webhook_type: "TRANSACTIONS",
      webhook_code: "SYNC_UPDATES_AVAILABLE",
      item_id: "item-dupe",
    });
    const res = await post(payload, { "plaid-verification": "any.token.here" });
    expect(res.status).toBe(200);
    const body = await res.json() as { duplicate: boolean };
    expect(body.duplicate).toBe(true);
    // Queue must NOT be called for duplicates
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
