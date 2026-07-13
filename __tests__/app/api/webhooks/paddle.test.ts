/**
 * Integration tests for POST /api/webhooks/paddle.
 *
 * The handler is processor-neutral: it calls `getBillingProvider().parseWebhook`
 * to turn the raw request into a `CanonicalBillingEvent`, then dispatches on
 * `event.kind`. So we mock the provider's parseWebhook to drive canonical
 * events directly (provider-specific parsing is unit-tested in
 * __tests__/lib/billing/paddle-webhook.test.ts).
 *
 * Covers: signature failure → 400; STATUS-AWARE dedupe (processed/processing
 * short-circuit, failed/received reprocess on retry, dead_letter acks with a
 * distinct alert); consumer vs coach routing; subscription.deleted → Plaid
 * revocation; scheduled-cancel admin alert; invoice success/failure/renewal;
 * trial-will-end; the HANDLE→RECORD→MIRROR ordering + failure modes; the seat
 * re-sync on a coach plan change; and the coach-plan supersede including the
 * refund-succeeded-but-cancel-failed partial-failure path (notify/email/audit
 * still fire, content reflects the failure).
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
// refundProratedRemainder + cancelImmediately are exercised by the coach-plan
// supersede path (a coach's own consumer sub is auto-cancelled+refunded).
const parseWebhook = jest.fn();
const refundProratedRemainder = jest.fn().mockResolvedValue({ refundedCents: 0 });
const cancelImmediately = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/billing", () => ({
  getBillingProvider: () => ({ id: "paddle", parseWebhook, refundProratedRemainder, cancelImmediately }),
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
// Hoisted like the other spies so tests can assert they were (not) called.
const applyCancellationLifecycle = jest.fn().mockResolvedValue(undefined);
const applyReactivationLifecycle = jest.fn().mockResolvedValue({ expired: false, needsPlaidReconnect: false });
jest.mock("@/lib/billing/cancellation-lifecycle", () => ({
  applyCancellationLifecycle:  (...a: unknown[]) => applyCancellationLifecycle(...a),
  applyReactivationLifecycle:  (...a: unknown[]) => applyReactivationLifecycle(...a),
}));

const writeAuditLog = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ writeAuditLog: (...a: unknown[]) => writeAuditLog(...a) }));

const notify = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));

const revokeAllUserPlaidItems = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/plaid/revoke", () => ({ revokeAllUserPlaidItems: (...a: unknown[]) => revokeAllUserPlaidItems(...a) }));

// Referral grant arms (consumer + coach) — spied so the tests can pin WHEN
// the webhook calls them (paid-active only; the pending-only/claim-first
// no-op on renewals/duplicates is unit-tested in the lib suites).
const grantReferralRewardIfEligible = jest.fn().mockResolvedValue(undefined);
const applyDeferredReferrerRewards = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/referrals", () => ({
  grantReferralRewardIfEligible: (...a: unknown[]) => grantReferralRewardIfEligible(...a),
  applyDeferredReferrerRewards: (...a: unknown[]) => applyDeferredReferrerRewards(...a),
}));
const grantCoachReferralRewardIfEligible = jest.fn().mockResolvedValue(undefined);
const applyDeferredCoachReferrerRewards = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/coach/referrals", () => ({
  grantCoachReferralRewardIfEligible: (...a: unknown[]) => grantCoachReferralRewardIfEligible(...a),
  applyDeferredCoachReferrerRewards: (...a: unknown[]) => applyDeferredCoachReferrerRewards(...a),
}));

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

function instrumentCore(opts: {
  // Row returned for the coach_subscriptions read isEntitledToApp performs in
  // the subscription_deleted bundled-access guard (null = no coach bundle).
  coachSubRow?: { status: string; trial_ends_at: string | null } | null;
} = {}): SqlLog[] {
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
    if (lastSql.includes("FROM coach_subscriptions")) return opts.coachSubRow ?? null;
    if (lastSql.includes("FROM profiles") && lastSql.includes("role = 'admin'")) return { id: "admin-1" };
    return null;
  });
  stmt.run.mockImplementation(async () => { log.push({ sql: lastSql, binds: [...lastBinds] }); return { success: true, meta: { changes: 1 } }; });
  return log;
}

function instrumentAudit(opts: { alreadySeen?: boolean; existingStatus?: string } = {}): SqlLog[] {
  const auditLog: SqlLog[] = [];
  const stmt = env.DB_AUDIT._stmt;
  let lastSql = "";
  let lastBinds: unknown[] = [];
  env.DB_AUDIT.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
  stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });
  if (opts.alreadySeen) {
    // recordWebhookEvent: INSERT returns changes=0 (row already exists), then
    // SELECT fetches the existing row (id + status) for the duplicate return.
    // `existingStatus` drives the route's dedup decision: processed/processing
    // short-circuit, failed/received reprocess, dead_letter alerts + acks.
    stmt.run.mockImplementation(async () => {
      auditLog.push({ sql: lastSql, binds: [...lastBinds] });
      return { success: true, meta: { changes: lastSql.trimStart().startsWith("INSERT") ? 0 : 1 } };
    });
    stmt.first.mockResolvedValue({ id: "existing-audit-id", status: opts.existingStatus ?? "processed" });
  } else {
    // New event: INSERT succeeds, subsequent UPDATEs (markEventProcessed /
    // markEventFailed) also run against the same stmt mock.
    stmt.run.mockImplementation(async () => {
      auditLog.push({ sql: lastSql, binds: [...lastBinds] });
      return { success: true, meta: { changes: 1 } };
    });
    stmt.first.mockResolvedValue(null);
  }
  return auditLog;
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

  it("short-circuits a duplicate of a PROCESSED event without re-dispatching", async () => {
    const coreLog = instrumentCore();
    instrumentAudit({ alreadySeen: true, existingStatus: "processed" });
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
    expect(env.BILLING_QUEUE.send).not.toHaveBeenCalled();
  });

  it("short-circuits a duplicate of an in-flight (processing) event", async () => {
    const coreLog = instrumentCore();
    instrumentAudit({ alreadySeen: true, existingStatus: "processing" });
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
  });

  it("REPROCESSES a Paddle retry of a previously FAILED event and marks the existing row processed", async () => {
    const coreLog = instrumentCore();
    const auditLog = instrumentAudit({ alreadySeen: true, existingStatus: "failed" });
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    // NOT treated as a duplicate — the handler re-runs.
    expect(await res.json()).toEqual({ received: true });
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeDefined();
    // …and the EXISTING webhook_events row (not a new one) flips to processed.
    const processedUpdate = auditLog.find((r) => r.sql.includes("status = 'processed'"));
    expect(processedUpdate).toBeDefined();
    expect(processedUpdate!.binds).toContain("existing-audit-id");
  });

  it("also reprocesses a duplicate stuck at 'received' (prior attempt died mid-handler)", async () => {
    const coreLog = instrumentCore();
    instrumentAudit({ alreadySeen: true, existingStatus: "received" });
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeDefined();
  });

  it("re-marks the EXISTING row failed (attempts path intact) when the retried handler throws again", async () => {
    instrumentCore();
    const auditLog = instrumentAudit({ alreadySeen: true, existingStatus: "failed" });
    env.DB_CORE._stmt.run.mockRejectedValue(new Error("D1 write failed again"));
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(500);
    // markEventFailed is fire-and-forget — flush microtasks before asserting.
    await new Promise((r) => setTimeout(r, 0));
    const failedUpdate = auditLog.find((r) => r.sql.includes("status = 'failed'"));
    expect(failedUpdate).toBeDefined();
    expect(failedUpdate!.binds).toContain("existing-audit-id");
  });

  it("acknowledges a retry of a DEAD-LETTERED event without re-dispatching (distinct alert, no retry loop)", async () => {
    const coreLog = instrumentCore();
    instrumentAudit({ alreadySeen: true, existingStatus: "dead_letter" });
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true, subscription: sub() } as CanonicalBillingEvent);
    const res = await post();
    // 200 so Paddle stops retrying — the operator gave up on this event on purpose.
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

  // ── Coach plan supersedes the coach's own personal consumer sub ───────────

  // Route the two reads the supersede path makes: the coach `existing` row
  // (prior status drives the transition test) and the coach's own consumer sub.
  function instrumentCoachSupersede(opts: {
    priorCoachStatus: string | null;
    consumerRef: string | null;
  }): void {
    const stmt = env.DB_CORE._stmt;
    let lastSql = "";
    env.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
    stmt.bind.mockReturnValue(stmt);
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    stmt.first.mockImplementation(async () => {
      if (lastSql.includes("FROM coach_subscriptions")) {
        return opts.priorCoachStatus === null
          ? null
          : { coach_id: "coach-uuid", plan: "starter", status: opts.priorCoachStatus, cancel_at_period_end: 0 };
      }
      // The supersede lookup: coach's OWN consumer sub.
      if (lastSql.includes("FROM subscriptions") && lastSql.includes("status IN ('active', 'trialing', 'past_due')")) {
        return opts.consumerRef ? { billing_subscription_ref: opts.consumerRef } : null;
      }
      return null;
    });
  }

  function coachEvent(created: boolean, status: string) {
    return { ...base(created ? "subscription.created" : "subscription.updated"),
      kind: "subscription_upsert", created,
      subscription: sub({ productKind: "coach", plan: "starter", status,
        customerRef: "cus_coach", subscriptionRef: "sub_coach", metadata: { coach_id: "coach-uuid" } }) } as CanonicalBillingEvent;
  }

  it("supersedes the coach's own consumer sub (refund+cancel) when the coach sub becomes active", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: "sub_personal" });
    refundProratedRemainder.mockResolvedValueOnce({ refundedCents: 640 });
    parseWebhook.mockResolvedValue(coachEvent(true, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    // Refund BEFORE cancel, both against the personal sub ref.
    expect(refundProratedRemainder).toHaveBeenCalledWith("sub_personal");
    expect(cancelImmediately).toHaveBeenCalledWith("sub_personal");
    const refundOrder = refundProratedRemainder.mock.invocationCallOrder[0] ?? Infinity;
    const cancelOrder = cancelImmediately.mock.invocationCallOrder[0] ?? -Infinity;
    expect(refundOrder).toBeLessThan(cancelOrder);
    // Coach is notified + emailed with the refunded amount.
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "coach-uuid", type: "subscription_superseded" }));
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "subscription_superseded", userId: "coach-uuid", refundedCents: 640 }),
    );
  });

  it("does NOT supersede while the coach sub is only trialing", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: "sub_personal" });
    parseWebhook.mockResolvedValue(coachEvent(true, "trialing"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(refundProratedRemainder).not.toHaveBeenCalled();
    expect(cancelImmediately).not.toHaveBeenCalled();
  });

  it("does NOT re-supersede on a renewal of an already-active coach sub", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: "active", consumerRef: "sub_personal" });
    parseWebhook.mockResolvedValue(coachEvent(false, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(cancelImmediately).not.toHaveBeenCalled();
  });

  it("no-ops the supersede when the coach has no personal consumer sub", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: null });
    parseWebhook.mockResolvedValue(coachEvent(true, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(refundProratedRemainder).not.toHaveBeenCalled();
    expect(cancelImmediately).not.toHaveBeenCalled();
  });

  it("still notifies, emails, and audits when the cancel throws AFTER a successful refund (BILL-1)", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: "sub_personal" });
    refundProratedRemainder.mockResolvedValueOnce({ refundedCents: 640 });
    cancelImmediately.mockRejectedValueOnce(new Error("paddle 500"));
    parseWebhook.mockResolvedValue(coachEvent(true, "active"));
    const res = await post();
    // The partial failure never fails the webhook (a 500 would poison dedup
    // with a retry that re-refunds nothing but re-alarms).
    expect(res.status).toBe(200);
    // The coach is STILL told — with copy that does NOT claim the personal sub
    // was cancelled, but does say the refund is on its way.
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: "coach-uuid",
      type:   "subscription_superseded",
      body:   expect.stringContaining("couldn't cancel"),
    }));
    const notifyArg = notify.mock.calls.map((c) => c[0] as { type?: string; body?: string })
      .find((a) => a.type === "subscription_superseded");
    expect(notifyArg?.body).toContain("$6.40");
    expect(notifyArg?.body).not.toContain("We cancelled");
    // The queued email still fires with the refunded amount…
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "subscription_superseded", userId: "coach-uuid", refundedCents: 640 }),
    );
    // …and the audit row records the partial state for manual reconciliation.
    const auditArg = writeAuditLog.mock.calls
      .map((c) => c[1] as { action?: string; success?: boolean; metadata?: Record<string, unknown> })
      .find((a) => a?.action === "subscription.superseded_by_coach_plan");
    expect(auditArg).toBeDefined();
    expect(auditArg!.success).toBe(false);
    expect(auditArg!.metadata).toEqual({ refundedCents: 640, cancelSucceeded: false });
  });

  it("audits cancelSucceeded=true on the happy supersede path", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: "sub_personal" });
    refundProratedRemainder.mockResolvedValueOnce({ refundedCents: 640 });
    parseWebhook.mockResolvedValue(coachEvent(true, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    const auditArg = writeAuditLog.mock.calls
      .map((c) => c[1] as { action?: string; success?: boolean; metadata?: Record<string, unknown> })
      .find((a) => a?.action === "subscription.superseded_by_coach_plan");
    expect(auditArg).toBeDefined();
    expect(auditArg!.success).toBe(true);
    expect(auditArg!.metadata).toEqual({ refundedCents: 640, cancelSucceeded: true });
    const notifyArg = notify.mock.calls.map((c) => c[0] as { type?: string; body?: string })
      .find((a) => a.type === "subscription_superseded");
    expect(notifyArg?.body).toContain("We cancelled your separate personal subscription");
  });

  // ── Referral grant arms (consumer + coach-refers-coach) ───────────────────

  it("calls the CONSUMER referral grant (never the coach one) when a consumer sub lands active", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.created"), kind: "subscription_upsert", created: true,
      subscription: sub({ status: "active" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(grantReferralRewardIfEligible).toHaveBeenCalledWith(expect.anything(), "u-1");
    expect(grantCoachReferralRewardIfEligible).not.toHaveBeenCalled();
    // Deferred referrer pass rides the same hook, AFTER the grant (so a
    // same-event referee discount occupies the slot first).
    expect(applyDeferredReferrerRewards).toHaveBeenCalledWith(expect.anything(), "u-1");
    expect(applyDeferredReferrerRewards.mock.invocationCallOrder[0]!)
      .toBeGreaterThan(grantReferralRewardIfEligible.mock.invocationCallOrder[0]!);
    expect(applyDeferredCoachReferrerRewards).not.toHaveBeenCalled();
  });

  it("calls the COACH referral grant (never the consumer one) when a coach sub lands active", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: null });
    parseWebhook.mockResolvedValue(coachEvent(true, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(grantCoachReferralRewardIfEligible).toHaveBeenCalledWith(expect.anything(), "coach-uuid");
    expect(grantReferralRewardIfEligible).not.toHaveBeenCalled();
    expect(applyDeferredCoachReferrerRewards).toHaveBeenCalledWith(expect.anything(), "coach-uuid");
    expect(applyDeferredReferrerRewards).not.toHaveBeenCalled();
  });

  it("NEVER calls the coach referral grant while the coach sub is only trialing", async () => {
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: null });
    parseWebhook.mockResolvedValue(coachEvent(true, "trialing"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(grantCoachReferralRewardIfEligible).not.toHaveBeenCalled();
  });

  it("re-enters the coach grant on an active renewal update — renewal safety lives in the lib's pending-only claim", async () => {
    // Mirrors the consumer arm exactly: the webhook calls the grant on EVERY
    // active upsert; grantCoachReferralRewardIfEligible itself no-ops unless a
    // `pending` coach_referrals row exists (claim-first — pinned in
    // __tests__/lib/coach/referrals.test.ts), so renewals grant nothing.
    instrumentAudit();
    instrumentCoachSupersede({ priorCoachStatus: "active", consumerRef: null });
    parseWebhook.mockResolvedValue(coachEvent(false, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(grantCoachReferralRewardIfEligible).toHaveBeenCalledWith(expect.anything(), "coach-uuid");
  });

  it("does NOT reach the coach grant on a duplicate delivery of a processed coach event", async () => {
    instrumentCoachSupersede({ priorCoachStatus: null, consumerRef: null });
    instrumentAudit({ alreadySeen: true, existingStatus: "processed" });
    parseWebhook.mockResolvedValue(coachEvent(true, "active"));
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(grantCoachReferralRewardIfEligible).not.toHaveBeenCalled();
  });

  it("processes a refund_rejected event as a passive alert — no state change", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("adjustment.updated"), kind: "refund_rejected",
      adjustmentRef: "adj_1", transactionRef: "txn_9", subscriptionRef: "sub_9" } as CanonicalBillingEvent);
    const res = await post();
    // 200 (recorded + processed) but purely an alert: no billing side effects.
    expect(res.status).toBe(200);
    expect(notify).not.toHaveBeenCalled();
    expect(cancelImmediately).not.toHaveBeenCalled();
    expect(refundProratedRemainder).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("revokes Plaid items and enqueues a cancellation email on subscription_deleted", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.canceled"), kind: "subscription_deleted",
      subscription: sub({ status: "cancelled", subscriptionRef: "sub_gone", cancelledAt: "2026-06-15T00:00:00Z" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(revokeAllUserPlaidItems).toHaveBeenCalledWith("u-1", "subscription_cancelled");
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "subscription_cancelled", userId: "u-1" }),
    );
  });

  it("still marks the row cancelled but SKIPS revoke/lifecycle/email when the user keeps bundled access (coach-plan supersede)", async () => {
    // The supersede scenario: the coach's personal consumer sub is cancelled
    // while their ACTIVE coach plan bundles the app. isEntitledToApp must see
    // the coach bundle and the handler must skip the churn side effects —
    // otherwise the coach's banks are severed and their budget is stamped
    // cancelled with nothing to ever un-stamp it.
    const coreLog = instrumentCore({ coachSubRow: { status: "active", trial_ends_at: null } });
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.canceled"), kind: "subscription_deleted",
      subscription: sub({ status: "cancelled", subscriptionRef: "sub_gone", cancelledAt: "2026-06-15T00:00:00Z" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    // Single-writer contract intact: the subscriptions row IS marked cancelled…
    const cancelWrite = coreLog.find((r) => r.sql.includes("UPDATE subscriptions") && r.sql.includes("'cancelled'"));
    expect(cancelWrite).toBeDefined();
    // …but none of the churn side effects fire for a still-entitled user.
    expect(revokeAllUserPlaidItems).not.toHaveBeenCalled();
    expect(applyCancellationLifecycle).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "subscription_cancelled" }),
    );
  });

  it("drops (acks + alerts, no write) a subscription_upsert whose price classifies as 'unknown'", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.updated"), kind: "subscription_upsert", created: false,
      subscription: sub({ productKind: "unknown", plan: null, priceRef: "pri_unconfigured" }) } as CanonicalBillingEvent);
    const res = await post();
    // Acked (200, so the processor stops retrying) but never misfiled as a
    // consumer row with a defaulted plan/tier.
    expect(res.status).toBe(200);
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
    expect(coreLog.find((r) => r.sql.includes("coach_subscriptions"))).toBeUndefined();
  });

  it("drops a subscription_deleted whose price classifies as 'unknown' instead of guessing a table", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.canceled"), kind: "subscription_deleted",
      subscription: sub({ productKind: "unknown", plan: null, priceRef: "pri_unconfigured", status: "cancelled" }) } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    // Neither table is written — in particular the customer-ref fallback must
    // NOT cancel the same customer's personal consumer row.
    expect(coreLog.find((r) => r.sql.includes("UPDATE subscriptions"))).toBeUndefined();
    expect(coreLog.find((r) => r.sql.includes("UPDATE coach_subscriptions"))).toBeUndefined();
    expect(revokeAllUserPlaidItems).not.toHaveBeenCalled();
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
    // No renewal email enqueued when isRenewalCycle is false.
    const queuedTypes = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls.map((c) => (c[0] as { type?: string })?.type);
    expect(queuedTypes).not.toContain("subscription_renewed");
  });

  it("enqueues a renewal email when isRenewalCycle is true", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("transaction.completed"), kind: "payment_succeeded",
      subscriptionRef: "sub_consumer", currentPeriodEndsAt: "2026-07-15T00:00:00.000Z", isRenewalCycle: true } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "subscription_renewed", userId: "u-1" }),
    );
  });

  it("marks the sub past_due and enqueues a payment_failed email", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("transaction.payment_failed"), kind: "payment_failed",
      subscriptionRef: "sub_consumer", invoiceRef: "txn_3" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    const pastDue = coreLog.find((r) => r.sql.includes("'past_due'"));
    expect(pastDue!.binds).toContain("sub_consumer");
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "payment_failed", userId: "u-1" }),
    );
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

  it("enqueues a trial_ending email on trial_will_end", async () => {
    instrumentCore();
    instrumentAudit();
    parseWebhook.mockResolvedValue({ ...base("subscription.trial_will_end"), kind: "trial_will_end",
      customerRef: "cus_consumer", trialEndsAt: "2026-07-01T00:00:00Z" } as CanonicalBillingEvent);
    const res = await post();
    expect(res.status).toBe(200);
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "trial_ending", userId: "u-1", trialEndsAt: "2026-07-01T00:00:00Z", timezone: "UTC" }),
    );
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
