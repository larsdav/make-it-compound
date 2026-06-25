/**
 * Integration tests for POST /api/webhooks/paddle.
 *
 * The handler is processor-neutral: it calls `getBillingProvider().parseWebhook`
 * to turn the raw request into a `CanonicalBillingEvent`, then dispatches on
 * `event.kind`. So we mock the provider's parseWebhook to drive canonical
 * events directly (provider-specific parsing is unit-tested in
 * __tests__/lib/billing/paddle-webhook.test.ts).
 *
 * Covers: signature failure → 400; idempotent dedupe; consumer vs coach
 * routing; subscription.deleted → Plaid revocation; scheduled-cancel admin
 * alert; invoice success/failure/renewal; trial-will-end; the HANDLE→RECORD→
 * MIRROR ordering + failure modes; and the seat re-sync on a coach plan change.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import type { CanonicalBillingEvent, CanonicalSubscriptionData } from "@/lib/billing/provider";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Drive canonical events straight into the handler by mocking the provider's
// parseWebhook. id="paddle" feeds the webhook_events `source` column.
const parseWebhook = jest.fn();
jest.mock("@/lib/billing", () => ({
  getBillingProvider: () => ({ id: "paddle", parseWebhook }),
}));

// The route reads clientLimitForPlan for the coach upsert.
jest.mock("@/lib/coach/billing", () => ({
  clientLimitForPlan: () => 10,
}));

// Sponsorship helpers the coach paths call — stub so no real Paddle API runs.
const invalidateSponsoredClientGates = jest.fn().mockResolvedValue(undefined);
const lapseSponsorshipsForCoach      = jest.fn().mockResolvedValue(0);
const syncSeatOverage                = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/coach/sponsorship", () => ({
  invalidateSponsoredClientGates: (...a: unknown[]) => invalidateSponsoredClientGates(...a),
  lapseSponsorshipsForCoach:      (...a: unknown[]) => lapseSponsorshipsForCoach(...a),
  syncSeatOverage:                (...a: unknown[]) => syncSeatOverage(...a),
}));

// Lifecycle side effects — stubbed so the test surface stays on DB state.
jest.mock("@/lib/billing/cancellation-lifecycle", () => ({
  applyCancellationLifecycle:  jest.fn().mockResolvedValue(undefined),
  applyReactivationLifecycle:  jest.fn().mockResolvedValue({ expired: false, needsPlaidReconnect: false }),
}));

jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { getUserById: jest.fn().mockResolvedValue({ data: { user: { id: "u-1", email: "user@example.com" } } }) } },
  }),
}));

const sendSubscriptionCancelledEmail = jest.fn().mockResolvedValue(undefined);
const sendSubscriptionRenewedEmail   = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/email", () => ({
  sendTrialEndingEmail:           jest.fn().mockResolvedValue(undefined),
  sendPaymentFailedEmail:         jest.fn().mockResolvedValue(undefined),
  sendSubscriptionCancelledEmail: (...a: unknown[]) => sendSubscriptionCancelledEmail(...a),
  sendSubscriptionRenewedEmail:   (...a: unknown[]) => sendSubscriptionRenewedEmail(...a),
}));

jest.mock("@/lib/audit", () => ({ writeAuditLog: jest.fn().mockResolvedValue(undefined) }));

const notify = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));

const revokeAllUserPlaidItems = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/plaid/revoke", () => ({ revokeAllUserPlaidItems: (...a: unknown[]) => revokeAllUserPlaidItems(...a) }));

// ── helpers ──────────────────────────────────────────────────────────────

function buildRequest(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/webhooks/paddle", {
    method: "POST",
    body: "{}",
    headers: { "Content-Type": "application/json", "paddle-signature": "ts=1;h1=sig", ...headers },
  });
}

function sub(overrides: Partial<CanonicalSubscriptionData> = {}): CanonicalSubscriptionData {
  return {
    productKind: "consumer", priceRef: "pri_x", plan: "monthly", tier: "base", status: "active",
    customerRef: "cus_consumer", subscriptionRef: "sub_consumer",
    currentPeriodEndsAt: "2026-07-15T00:00:00.000Z", trialEndsAt: null, cancelledAt: null,
    cancelAtPeriodEnd: false, cancelAt: null, metadata: {}, ...overrides,
  };
}
const base = (eventType: string) => ({ eventId: `evt_${eventType}_${Math.random()}`, eventType, rawBody: "{}" });

interface SqlLog { sql: string; binds: unknown[] }

function instrumentCore(): SqlLog[] {
  const log: SqlLog[] = [];
  const stmt = env.DB_CORE._stmt;
  let lastSql = "";
  let lastBinds: unknown[] = [];
  env.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
  stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM subscriptions") && lastSql.includes("billing_customer_ref")) {
      return { user_id: "u-1", cancel_at_period_end: 0 };
    }
    if (lastSql.includes("FROM subscriptions") && lastSql.includes("billing_subscription_ref")) {
      return { user_id: "u-1" };
    }
    if (lastSql.includes("FROM coach_subscriptions")) return null;
    if (lastSql.includes("FROM profiles") && lastSql.includes("role = 'admin'")) return { id: "admin-1" };
    return null;
  });
  stmt.run.mockImplementation(async () => { log.push({ sql: lastSql, binds: [...lastBinds] }); return { success: true, meta: { changes: 1 } }; });
  return log;
}

function instrumentAudit(opts: { alreadySeen?: boolean } = {}): void {
  const stmt = env.DB_AUDIT._stmt;
  env.DB_AUDIT.prepare.mockImplementation(() => stmt);
  stmt.bind.mockReturnValue(stmt);
  if (opts.alreadySeen) {
    // recordWebhookEvent: INSERT returns changes=0 (row already exists),
    // then SELECT fetches the existing row for the duplicate return.
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    stmt.first.mockResolvedValue({ id: "existing-audit-id", status: "received" });
  } else {
    // New event: INSERT succeeds, subsequent UPDATEs (markEventProcessed /
    // markEventFailed) also run against the same stmt mock.
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    stmt.first.mockResolvedValue(null);
  }
}

async function post() {
  const { POST } = await import("@/app/api/webhooks/paddle/route");
  return POST(buildRequest());
}

// ── tests ────────────────────────────────────────────────────────────────

describe("POST /api/webhooks/paddle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    parseWebhook.mockReset();
  });

  it("returns 400 when parseWebhook rejects (bad signature)", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockRejectedValue(new Error("bad signature"));
    const res = await post();
    expect(res.status).toBe(400);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("short-circuits a duplicate event without re-dispatching", async () => {
    const coreLog = instrumentCore();
    instrumentAudit({ alreadySeen: true });
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
    expect(env.BILLING_QUEUE.send).not.toHaveBeenCalled();
  });

  it("upserts a consumer subscription, never touching coach_subscriptions", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true,
      subscription: sub({ status: "trialing", plan: "monthly" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    const upsert = coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"));
    expect(upsert).toBeDefined();
    // Bind order: id, user_id, customer_ref, sub_ref, plan, plan_tier, status, …
    expect(upsert!.binds[2]).toBe("cus_consumer");
    expect(upsert!.binds[3]).toBe("sub_consumer");
    expect(upsert!.binds[4]).toBe("monthly");
    expect(upsert!.binds[5]).toBe("base");      // default tier
    expect(upsert!.binds[6]).toBe("trialing");  // status
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO coach_subscriptions"))).toBeUndefined();
  });

  it("persists plan_tier='plus' when the canonical subscription is the Plus tier", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true,
      subscription: sub({ status: "active", plan: "annual", tier: "plus" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    const upsert = coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"));
    expect(upsert).toBeDefined();
    expect(upsert!.sql).toContain("plan_tier");
    expect(upsert!.binds[4]).toBe("annual");
    expect(upsert!.binds[5]).toBe("plus");      // tier persisted
  });

  it("routes a coach subscription to coach_subscriptions, never subscriptions", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true,
      subscription: sub({ productKind: "coach", plan: "starter", customerRef: "cus_coach", subscriptionRef: "sub_coach", metadata: { coach_id: "coach-uuid" } }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO coach_subscriptions"))).toBeDefined();
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions\n"))).toBeUndefined();
  });

  it("re-syncs seat overage on a coach plan change (fix b)", async () => {
    instrumentCore();
    instrumentAudit();
    // Existing coach row on a different plan → plan-change branch fires.
    env.DB_CORE._stmt.first.mockImplementation(async () => ({ coach_id: "coach-uuid", plan: "starter", cancel_at_period_end: 0 }));
    parseWebhook.mockResolvedValue({ ...base("subscription.updated"), kind: "subscription_upsert", created: false,
      subscription: sub({ productKind: "coach", plan: "growth", customerRef: "cus_coach", subscriptionRef: "sub_coach", metadata: { coach_id: "coach-uuid" } }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(syncSeatOverage).toHaveBeenCalledWith("coach-uuid");
  });

  it("revokes Plaid items and emails the user on subscription_deleted", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.canceled"), kind: "subscription_deleted",
      subscription: sub({ status: "cancelled", subscriptionRef: "sub_gone", cancelledAt: "2026-06-15T00:00:00Z" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(revokeAllUserPlaidItems).toHaveBeenCalledWith("u-1", "subscription_cancelled");
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSubscriptionCancelledEmail).toHaveBeenCalledWith("user@example.com");
  });

  it("stores cancel_at_period_end and alerts the admin on a scheduled cancellation", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.updated"), kind: "subscription_upsert", created: false,
      subscription: sub({ status: "active", cancelAtPeriodEnd: true, cancelAt: "2026-07-15T00:00:00.000Z" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    const upsert = coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"));
    // plan_tier inserted at bind[5] shifts the tail by one:
    // cancel_at_period_end → bind[10], cancel_at → bind[11].
    expect(upsert!.binds[10]).toBe(1);
    expect(upsert!.binds[11]).not.toBeNull();
    expect(notify).toHaveBeenCalledTimes(1);
    const arg = notify.mock.calls[0][0] as { userId: string; type: string; metadata?: { kind?: string } };
    expect(arg.userId).toBe("admin-1");
    expect(arg.metadata?.kind).toBe("consumer");
  });

  it("flips trialing → active on payment_succeeded, excluding cancelled rows", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("transaction.completed"), kind: "payment_succeeded",
      subscriptionRef: "sub_consumer", currentPeriodEndsAt: "2026-07-15T00:00:00.000Z", isRenewalCycle: false } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    const consumerFlip = coreLog.find((r) => r.sql.includes("UPDATE subscriptions") && r.sql.includes("'active'"));
    const coachFlip    = coreLog.find((r) => r.sql.includes("UPDATE coach_subscriptions") && r.sql.includes("'active'"));
    expect(consumerFlip!.sql).toContain("status NOT IN ('cancelled', 'trialing')");
    expect(coachFlip!.sql).toContain("status NOT IN ('cancelled', 'trialing')");
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSubscriptionRenewedEmail).not.toHaveBeenCalled();
  });

  it("sends the renewal email when isRenewalCycle is true", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("transaction.completed"), kind: "payment_succeeded",
      subscriptionRef: "sub_consumer", currentPeriodEndsAt: "2026-07-15T00:00:00.000Z", isRenewalCycle: true } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSubscriptionRenewedEmail).toHaveBeenCalledWith("user@example.com");
  });

  it("marks the sub past_due and emails the user on payment_failed", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    const { sendPaymentFailedEmail } = jest.requireMock("@/lib/email") as { sendPaymentFailedEmail: jest.Mock };
    parseWebhook.mockResolvedValue({ ...base("transaction.payment_failed"), kind: "payment_failed",
      subscriptionRef: "sub_consumer", invoiceRef: "txn_3" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    const pastDue = coreLog.find((r) => r.sql.includes("'past_due'"));
    expect(pastDue!.binds).toContain("sub_consumer");
    await new Promise((r) => setTimeout(r, 0));
    expect(sendPaymentFailedEmail).toHaveBeenCalledWith("user@example.com");
  });

  it("marks coach_subscriptions past_due (not the consumer table) when a COACH payment fails", async () => {
    instrumentAudit();
    // SQL-aware harness: the ref is owned by a coach sub, not a consumer sub.
    const log: SqlLog[] = [];
    const stmt = env.DB_CORE._stmt;
    let lastSql = "";
    let lastBinds: unknown[] = [];
    env.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
    stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });
    stmt.first.mockImplementation(async () => {
      if (lastSql.includes("FROM subscriptions") && lastSql.includes("billing_subscription_ref")) return null;
      if (lastSql.includes("FROM coach_subscriptions") && lastSql.includes("billing_subscription_ref")) return { coach_id: "coach-uuid" };
      return null;
    });
    stmt.run.mockImplementation(async () => { log.push({ sql: lastSql, binds: [...lastBinds] }); return { success: true, meta: { changes: 1 } }; });

    parseWebhook.mockResolvedValue({ ...base("transaction.payment_failed"), kind: "payment_failed",
      subscriptionRef: "sub_coach", invoiceRef: "txn_c" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);

    const coachPastDue = log.find((r) => r.sql.includes("UPDATE coach_subscriptions") && r.sql.includes("'past_due'"));
    expect(coachPastDue).toBeDefined();
    expect(coachPastDue!.binds).toContain("sub_coach");
    // The consumer table is NOT flipped for a coach decline.
    expect(log.find((r) => r.sql.includes("UPDATE subscriptions") && r.sql.includes("'past_due'"))).toBeUndefined();
    // Sponsored clients' coverage may lapse → their gate caches are busted.
    expect(invalidateSponsoredClientGates).toHaveBeenCalledWith("coach-uuid");
  });

  it("on subscription_deleted, stamps cancelled_at + access cutoff from the event (immediate cancel ends access now)", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    // Immediate cancel: Paddle nulls the billing period → cutoff must fall back
    // to the cancel time, not a stale future period-end.
    parseWebhook.mockResolvedValue({ ...base("subscription.canceled"), kind: "subscription_deleted",
      subscription: sub({ status: "cancelled", subscriptionRef: "sub_gone", cancelledAt: "2026-06-15T00:00:00.000Z", currentPeriodEndsAt: null }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);

    const cancelUpdate = coreLog.find((r) =>
      r.sql.includes("UPDATE subscriptions") && r.sql.includes("'cancelled'") && r.sql.includes("current_period_ends_at"));
    expect(cancelUpdate).toBeDefined();
    // binds: cancelled_at, current_period_ends_at(cutoff), entitlement_lost_at, ref
    expect(cancelUpdate!.binds[0]).toBe("2026-06-15T00:00:00.000Z");       // event time, not processing time
    expect(cancelUpdate!.binds[1]).toBe("2026-06-15T00:00:00.000Z");       // cutoff = cancel time on immediate cancel
    expect(cancelUpdate!.binds[3]).toBe("sub_gone");
  });

  it("emails the user on trial_will_end", async () => {
    instrumentCore();
    instrumentAudit();
    const { sendTrialEndingEmail } = jest.requireMock("@/lib/email") as { sendTrialEndingEmail: jest.Mock };
    parseWebhook.mockResolvedValue({ ...base("subscription.trial_will_end"), kind: "trial_will_end",
      customerRef: "cus_consumer", trialEndsAt: "2026-07-01T00:00:00Z" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendTrialEndingEmail).toHaveBeenCalledWith("user@example.com", expect.any(String), expect.any(String));
  });

  it("returns 500 and marks the event as failed (not lost) when a handler throws", async () => {
    instrumentCore();
    instrumentAudit();
    const auditStmt = env.DB_AUDIT._stmt;
    env.DB_CORE._stmt.run.mockRejectedValue(new Error("D1 write failed"));
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(500);
    // The audit row IS inserted (early recording) even when the handler throws —
    // previously the event would be silently lost; now it lands as 'failed'.
    expect(auditStmt.run).toHaveBeenCalled();
    expect(env.BILLING_QUEUE.send).not.toHaveBeenCalled();
  });

  it("returns 500 when the initial webhook record insert fails", async () => {
    instrumentCore();
    const auditStmt = env.DB_AUDIT._stmt;
    env.DB_AUDIT.prepare.mockImplementation(() => auditStmt);
    auditStmt.bind.mockReturnValue(auditStmt);
    auditStmt.first.mockResolvedValue(null);
    auditStmt.run.mockRejectedValue(new Error("audit D1 down"));
    parseWebhook.mockResolvedValue({ ...base("report.created"), kind: "unhandled" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(500);
  });

  it("still returns 200 when the queue mirror fails", async () => {
    instrumentCore();
    instrumentAudit();
    env.BILLING_QUEUE.send = jest.fn().mockRejectedValue(new Error("queue down"));
    parseWebhook.mockResolvedValue({ ...base("report.created"), kind: "unhandled" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    env.BILLING_QUEUE.send = jest.fn().mockResolvedValue(undefined);
  });

  it("ignores unknown event kinds but records them as processed", async () => {
    const coreLog = instrumentCore();
    const auditStmt = env.DB_AUDIT._stmt;
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("report.created"), kind: "unhandled" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
    expect(auditStmt.run).toHaveBeenCalled();
  });
});
