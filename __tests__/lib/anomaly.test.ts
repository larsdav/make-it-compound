/**
 * Anomaly detection tests against D1 audit_log + Resend email.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockEmailSend = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/email", () => ({
  createResendClient: () => ({ emails: { send: jest.fn().mockResolvedValue({ error: null }) } }),
  trackedSend:        (input: unknown) => mockEmailSend(input),
  htmlToText:         (s: string) => s,
}));

jest.mock("@/lib/constants", () => ({
  SITE_NAME: "Make It Compound",
  SITE_URL: "https://makeitcompound.com",
}));

import {
  detectFailedLoginBurst,
  detectReadRateBurst,
  detectPlaidWebhookTamper,
  detectUnauthorizedAccess,
} from "@/lib/anomaly";

const ADMIN_EMAIL = "admin@example.com";

beforeEach(() => {
  jest.clearAllMocks();
  process.env.ADMIN_ALERT_EMAIL = ADMIN_EMAIL;
  process.env.RESEND_API_KEY = "test-key";
  process.env.RESEND_FROM_EMAIL = "noreply@test.com";

  // Capture audit_log inserts via D1 mock. After migration 0006 + the
  // writeAuditWithContext refactor, INSERT bindings layout is:
  //   [id, user_id, action, resource_type, resource_id, ip_address,
  //    user_agent, success, metadata, created_at, prev_hash, row_hash]
  // where metadata is at index 8.
  env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

function lastAuditMeta(): { kind?: string; ip?: string; reason?: string; userId?: string; requestingUserId?: string; targetResourceId?: string; resourceType?: string; rowCount?: number } | null {
  const calls = env.DB_AUDIT._stmt.bind.mock.calls as unknown[][];
  for (let i = calls.length - 1; i >= 0; i--) {
    const args = calls[i]!;
    // The INSERT call has 12 bind args; readLastHash calls .bind() with 0.
    const metaJson = args[8] as string | undefined;
    if (typeof metaJson === "string") {
      try { return JSON.parse(metaJson); } catch { /* keep scanning */ }
    }
  }
  return null;
}

function auditInsertCount(): number {
  // Each successful recordAndAlert path calls .run() once for the actual
  // INSERT into audit_log. readLastHash uses .first() only.
  return env.DB_AUDIT._stmt.run.mock.calls.length;
}

// ── detectFailedLoginBurst ────────────────────────────────────────────────────

describe("detectFailedLoginBurst", () => {
  it("does not alert below the threshold", async () => {
    for (let i = 0; i < 9; i++) {
      await detectFailedLoginBurst({ ip: "burst-test-ip-1", email: "x@x.com" });
    }
    expect(auditInsertCount()).toBe(0);
    expect(mockEmailSend).not.toHaveBeenCalled();
  });

  it("fires alert on the 11th failed attempt from the same IP", async () => {
    const ip = "burst-test-ip-2";
    for (let i = 0; i < 11; i++) {
      await detectFailedLoginBurst({ ip, email: "attacker@evil.com" });
    }
    expect(auditInsertCount()).toBe(1);
    const meta = lastAuditMeta()!;
    expect(meta.kind).toBe("failed_login_burst");
    expect(meta.ip).toBe(ip);
  });

  it("sends an alert email to ADMIN_ALERT_EMAIL", async () => {
    const ip = "burst-test-ip-3";
    for (let i = 0; i < 11; i++) await detectFailedLoginBurst({ ip });
    expect(mockEmailSend).toHaveBeenCalledTimes(1);
    expect(mockEmailSend.mock.calls[0][0].to).toBe(ADMIN_EMAIL);
    expect(mockEmailSend.mock.calls[0][0].subject).toContain("failed_login_burst");
  });

  it("does not send email when ADMIN_ALERT_EMAIL is unset", async () => {
    delete process.env.ADMIN_ALERT_EMAIL;
    const ip = "burst-test-ip-4";
    for (let i = 0; i < 11; i++) await detectFailedLoginBurst({ ip });
    expect(auditInsertCount()).toBe(1);
    expect(mockEmailSend).not.toHaveBeenCalled();
  });

  it("treats different IPs independently", async () => {
    for (let i = 0; i < 11; i++) await detectFailedLoginBurst({ ip: "unique-ip-a" });
    for (let i = 0; i < 5; i++)  await detectFailedLoginBurst({ ip: "unique-ip-b" });
    expect(auditInsertCount()).toBe(1);
  });
});

// ── detectReadRateBurst ───────────────────────────────────────────────────────

describe("detectReadRateBurst", () => {
  it("fires immediately when a single request returns ≥1000 rows", async () => {
    await detectReadRateBurst({ userId: "user-heavy-reader", rowCount: 1000, resource: "transaction" });
    expect(auditInsertCount()).toBe(1);
    const meta = lastAuditMeta()!;
    expect(meta.kind).toBe("read_rate_burst");
    expect(meta.rowCount).toBe(1000);
  });

  it("fires when cumulative rows exceed threshold within 60 s", async () => {
    const userId = `user-cumulative-${Date.now()}`;
    await detectReadRateBurst({ userId, rowCount: 999, resource: "transaction" });
    expect(auditInsertCount()).toBe(0);
    await detectReadRateBurst({ userId, rowCount: 2, resource: "transaction" });
    expect(auditInsertCount()).toBe(1);
  });

  it("does not alert when row count is well below threshold", async () => {
    await detectReadRateBurst({ userId: `user-normal-${Date.now()}`, rowCount: 50, resource: "transaction" });
    expect(auditInsertCount()).toBe(0);
  });

  it("sends alert email on trigger", async () => {
    await detectReadRateBurst({ userId: "user-email-test", rowCount: 1500, resource: "transaction", ip: "1.2.3.4" });
    expect(mockEmailSend).toHaveBeenCalledTimes(1);
    expect(mockEmailSend.mock.calls[0][0].subject).toContain("read_rate_burst");
  });
});

// ── detectPlaidWebhookTamper ──────────────────────────────────────────────────

describe("detectPlaidWebhookTamper", () => {
  it("always fires — no threshold", async () => {
    await detectPlaidWebhookTamper({ ip: "5.6.7.8", reason: "signature_invalid" });
    expect(auditInsertCount()).toBe(1);
    const meta = lastAuditMeta()!;
    expect(meta.kind).toBe("plaid_webhook_tamper");
    expect(meta.reason).toBe("signature_invalid");
    expect(meta.ip).toBe("5.6.7.8");
  });

  it("fires on every call", async () => {
    await detectPlaidWebhookTamper({ ip: "5.6.7.8", reason: "body_hash_mismatch" });
    await detectPlaidWebhookTamper({ ip: "5.6.7.8", reason: "body_hash_mismatch" });
    expect(auditInsertCount()).toBe(2);
  });

  it("sends alert email", async () => {
    await detectPlaidWebhookTamper({ ip: "1.1.1.1" });
    expect(mockEmailSend).toHaveBeenCalledTimes(1);
    expect(mockEmailSend.mock.calls[0][0].to).toBe(ADMIN_EMAIL);
  });
});

// ── detectUnauthorizedAccess ──────────────────────────────────────────────────

describe("detectUnauthorizedAccess", () => {
  it("logs requesting user + target resource", async () => {
    await detectUnauthorizedAccess({
      requestingUserId: "attacker-uid",
      targetResourceId: "victim-account-id",
      resourceType: "account",
      ip: "3.3.3.3",
    });
    expect(auditInsertCount()).toBe(1);
    const meta = lastAuditMeta()!;
    expect(meta.kind).toBe("unauthorized_access");
    expect(meta.requestingUserId).toBe("attacker-uid");
    expect(meta.targetResourceId).toBe("victim-account-id");
    expect(meta.resourceType).toBe("account");
  });

  it("sends alert email", async () => {
    await detectUnauthorizedAccess({
      requestingUserId: "uid-x", targetResourceId: "rid-y", resourceType: "transaction",
    });
    expect(mockEmailSend.mock.calls[0][0].subject).toContain("unauthorized_access");
  });

  it("fires on every attempt", async () => {
    await detectUnauthorizedAccess({ requestingUserId: "u", targetResourceId: "r1", resourceType: "account" });
    await detectUnauthorizedAccess({ requestingUserId: "u", targetResourceId: "r2", resourceType: "account" });
    expect(auditInsertCount()).toBe(2);
  });
});

// ── Resilience ────────────────────────────────────────────────────────────────

describe("resilience", () => {
  it("never throws even when audit DB write fails", async () => {
    env.DB_AUDIT._stmt.run.mockRejectedValueOnce(new Error("DB down"));
    await expect(
      detectPlaidWebhookTamper({ ip: "1.2.3.4", reason: "test" }),
    ).resolves.toBeUndefined();
  });

  it("never throws even when email send fails", async () => {
    mockEmailSend.mockRejectedValueOnce(new Error("SMTP error"));
    await expect(
      detectUnauthorizedAccess({ requestingUserId: "u", targetResourceId: "r", resourceType: "account" }),
    ).resolves.toBeUndefined();
  });
});
