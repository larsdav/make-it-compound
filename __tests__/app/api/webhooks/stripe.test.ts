/**
 * Integration tests for POST /api/webhooks/stripe.
 *
 * Covers the critical behaviours documented in CLAUDE.md:
 *   • signature verification failure → 400
 *   • idempotent dedupe via webhook_events (Stripe event.id)
 *   • dispatch on event type
 *   • consumer vs coach price-id routing into the right table
 *   • customer.subscription.deleted triggers Plaid revocation
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Signature verification is unit-tested in __tests__/lib/stripe.test.ts.
// Here we mock the wrapper so we can drive event payloads + verify the
// rotation/failure branches at the route level.
const verifyStripeSignature = jest.fn();
jest.mock("@/lib/stripe", () => ({
  verifyStripeSignature,
  planForPriceId: (id: string | null) => {
    if (id === "price_consumer_m") return "monthly";
    if (id === "price_consumer_a") return "annual";
    return null;
  },
  subscriptionKindForPriceId: (id: string | null) => {
    if (id === "price_consumer_m" || id === "price_consumer_a") return "consumer";
    if (id === "price_coach_starter") return "coach";
    return "unknown";
  },
}));

jest.mock("@/lib/coach/billing", () => ({
  coachPlanForPriceId: (id: string | null) => (id === "price_coach_starter" ? "starter" : null),
  // `lib/coach/billing` re-exports clientLimitForPlan from lib/coach/limits;
  // the route imports it from billing, so the mock has to provide it too.
  clientLimitForPlan: () => 10,
}));
jest.mock("@/lib/coach/limits", () => ({
  clientLimitForPlan: () => 10,
}));
// Price→plan classification moved into the billing provider (parseWebhook),
// which resolves coach plans via lib/coach/plans (the dep-free source), so the
// route's processor-neutral handler stays decoupled. Partial-mock just the
// price-id lookup; keep the rest of the (dependency-free) module real.
jest.mock("@/lib/coach/plans", () => ({
  ...jest.requireActual("@/lib/coach/plans"),
  coachPlanForPriceId: (id: string | null) => (id === "price_coach_starter" ? "starter" : null),
}));

// createAdminClient is only used to look up emails for transactional
// notifications. Return a stub so the route doesn't try to hit Supabase.
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({
    auth: {
      admin: {
        getUserById: jest.fn().mockResolvedValue({
          data: { user: { id: "u-1", email: "user@example.com" } },
        }),
      },
    },
  }),
}));

// Email sends + audit log are fire-and-forget side effects. Stub them so
// the test surface stays focused on DB state transitions.
const sendSubscriptionCancelledEmail = jest.fn().mockResolvedValue(undefined);
const sendSubscriptionRenewedEmail   = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/email", () => ({
  sendTrialEndingEmail:           jest.fn().mockResolvedValue(undefined),
  sendPaymentFailedEmail:         jest.fn().mockResolvedValue(undefined),
  sendSubscriptionCancelledEmail: (...a: unknown[]) => sendSubscriptionCancelledEmail(...a),
  sendSubscriptionRenewedEmail:   (...a: unknown[]) => sendSubscriptionRenewedEmail(...a),
}));

jest.mock("@/lib/audit", () => ({
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

// In-app admin churn alert — capture invocations to assert the no→yes
// cancel-at-period-end transition fires it.
const notify = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({
  notify: (...a: unknown[]) => notify(...a),
}));

const revokeAllUserPlaidItems = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/plaid/revoke", () => ({
  revokeAllUserPlaidItems: (...a: unknown[]) => revokeAllUserPlaidItems(...a),
}));

// ── helpers ──────────────────────────────────────────────────────────────

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/webhooks/stripe", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json", "stripe-signature": "t=1,v1=sig", ...headers },
  });
}

interface SqlLog { sql: string; binds: unknown[] }

function instrumentCore(): SqlLog[] {
  const log: SqlLog[] = [];
  const stmt = env.DB_CORE._stmt;
  let lastSql = "";
  let lastBinds: unknown[] = [];
  env.DB_CORE.prepare.mockImplementation((sql: string) => { lastSql = sql; return stmt; });
  stmt.bind.mockImplementation((...binds: unknown[]) => { lastBinds = binds; return stmt; });
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM subscriptions") && lastSql.includes("stripe_customer_id")) {
      // Existing consumer row with NO pending cancel (cancel_at_period_end 0)
      // so a webhook carrying cancel_at_period_end=true is a fresh transition.
      return { user_id: "u-1", cancel_at_period_end: 0 };
    }
    if (lastSql.includes("FROM subscriptions") && lastSql.includes("stripe_subscription_id")) {
      return { user_id: "u-1" };
    }
    if (lastSql.includes("FROM coach_subscriptions")) {
      return null; // no existing row — drive the metadata path
    }
    if (lastSql.includes("FROM profiles") && lastSql.includes("role = 'admin'")) {
      return { id: "admin-1" }; // resolve the admin for the in-app churn alert
    }
    return null;
  });
  stmt.run.mockImplementation(async () => {
    log.push({ sql: lastSql, binds: [...lastBinds] });
    return { success: true, meta: { changes: 1 } };
  });
  return log;
}

function instrumentAudit(opts: { alreadySeen?: boolean } = {}): void {
  const stmt = env.DB_AUDIT._stmt;
  env.DB_AUDIT.prepare.mockImplementation(() => stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(opts.alreadySeen ? { id: "existing" } : null);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
}

// ── tests ────────────────────────────────────────────────────────────────

describe("POST /api/webhooks/stripe", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyStripeSignature.mockReset();
  });

  it("returns 400 when the signature is invalid", async () => {
    instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockImplementation(() => {
      throw new Error("bad signature");
    });
    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));
    expect(res.status).toBe(400);
    // Must not reach DB writes when sig fails.
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("short-circuits a duplicate event without re-dispatching", async () => {
    const coreLog = instrumentCore();
    instrumentAudit({ alreadySeen: true });
    verifyStripeSignature.mockReturnValue({
      id: "evt_dup",
      type: "customer.subscription.created",
      data: { object: { id: "sub_x", customer: "cus_x", status: "active", items: { data: [] } } },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    // Confirms the handler never wrote to subscriptions (i.e. the
    // SubscriptionUpsert path didn't run).
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
  });

  it("upserts a consumer subscription on customer.subscription.created", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_consumer",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_consumer",
          customer: "cus_consumer",
          status: "trialing",
          trial_end: 1_700_000_000,
          canceled_at: null,
          items: {
            data: [{
              price: { id: "price_consumer_m" },
              current_period_end: 1_705_000_000,
            }],
          },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    const upsert = coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"));
    expect(upsert).toBeDefined();
    // Bind order from route: id, user_id, stripe_customer_id, sub_id, plan, status, trial, period, cancelled
    expect(upsert!.binds[2]).toBe("cus_consumer");
    expect(upsert!.binds[3]).toBe("sub_consumer");
    expect(upsert!.binds[4]).toBe("monthly");
    expect(upsert!.binds[5]).toBe("trialing");
    // MUST NOT have written to coach_subscriptions.
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO coach_subscriptions"))).toBeUndefined();
  });

  it("routes a coach price id to coach_subscriptions, never subscriptions", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_coach",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_coach",
          customer: "cus_coach",
          status: "active",
          trial_end: null,
          canceled_at: null,
          metadata: { coach_id: "coach-uuid" },
          items: {
            data: [{
              price: { id: "price_coach_starter" },
              current_period_end: 1_705_000_000,
            }],
          },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO coach_subscriptions"))).toBeDefined();
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions\n"))).toBeUndefined();
  });

  it("revokes Plaid items and emails the user on customer.subscription.deleted", async () => {
    instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_cancel",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_gone",
          customer: "cus_gone",
          status: "canceled",
          canceled_at: 1_700_000_000,
          items: { data: [{ price: { id: "price_consumer_m" } }] },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    expect(revokeAllUserPlaidItems).toHaveBeenCalledWith("u-1", "subscription_cancelled");
    // Email send is fire-and-forget; let the microtask queue drain.
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSubscriptionCancelledEmail).toHaveBeenCalledWith("user@example.com");
  });

  it("stores cancel_at_period_end and alerts the admin on a scheduled cancellation", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_cancel_scheduled",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_consumer",
          customer: "cus_consumer",
          status: "active", // still active — cancel-at-period-end keeps access
          trial_end: null,
          canceled_at: null,
          cancel_at_period_end: true,
          cancel_at: 1_705_000_000,
          items: {
            data: [{ price: { id: "price_consumer_m" }, current_period_end: 1_705_000_000 }],
          },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    const upsert = coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"));
    expect(upsert).toBeDefined();
    // Bind order: id, user, customer, sub, plan, status, trial, period,
    // cancelled, cancel_at_period_end(9), cancel_at(10).
    expect(upsert!.binds[9]).toBe(1);
    expect(upsert!.binds[10]).not.toBeNull();
    // Admin got the in-app churn alert, tagged as a consumer cancellation.
    expect(notify).toHaveBeenCalledTimes(1);
    const arg = notify.mock.calls[0][0] as { userId: string; type: string; metadata?: { kind?: string } };
    expect(arg.userId).toBe("admin-1");
    expect(arg.type).toBe("system");
    expect(arg.metadata?.kind).toBe("consumer");
  });

  it("does NOT re-alert when cancel_at_period_end was already set", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    // Existing row already pending cancel → no new transition, no alert.
    env.DB_CORE._stmt.first.mockImplementation(async () => ({ user_id: "u-1", cancel_at_period_end: 1 }));
    verifyStripeSignature.mockReturnValue({
      id: "evt_cancel_repeat",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_consumer",
          customer: "cus_consumer",
          status: "active",
          trial_end: null,
          canceled_at: null,
          cancel_at_period_end: true,
          cancel_at: 1_705_000_000,
          items: { data: [{ price: { id: "price_consumer_m" }, current_period_end: 1_705_000_000 }] },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeDefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("flips trialing → active on invoice.payment_succeeded without resurrecting cancelled rows", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_inv_ok",
      type: "invoice.payment_succeeded",
      data: {
        object: {
          id: "in_1",
          subscription: "sub_consumer",
          period_end: 1_705_000_000,
          billing_reason: "subscription_create",
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    // Both tables get the status flip — and BOTH must exclude cancelled rows
    // (a late catchup invoice must never resurrect a hard-cancelled sub).
    const consumerFlip = coreLog.find((r) => r.sql.includes("UPDATE subscriptions") && r.sql.includes("'active'"));
    const coachFlip    = coreLog.find((r) => r.sql.includes("UPDATE coach_subscriptions") && r.sql.includes("'active'"));
    expect(consumerFlip).toBeDefined();
    expect(coachFlip).toBeDefined();
    expect(consumerFlip!.sql).toContain("status != 'cancelled'");
    expect(coachFlip!.sql).toContain("status != 'cancelled'");
    // Not a renewal cycle — no renewal email.
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSubscriptionRenewedEmail).not.toHaveBeenCalled();
  });

  it("sends the renewal email only for billing_reason=subscription_cycle", async () => {
    instrumentCore();
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_inv_cycle",
      type: "invoice.payment_succeeded",
      data: {
        object: {
          id: "in_2",
          subscription: "sub_consumer",
          period_end: 1_705_000_000,
          billing_reason: "subscription_cycle",
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSubscriptionRenewedEmail).toHaveBeenCalledWith("user@example.com");
  });

  it("marks the sub past_due and emails the user on invoice.payment_failed", async () => {
    const coreLog = instrumentCore();
    instrumentAudit();
    const { sendPaymentFailedEmail } = jest.requireMock("@/lib/email") as {
      sendPaymentFailedEmail: jest.Mock;
    };
    verifyStripeSignature.mockReturnValue({
      id: "evt_inv_fail",
      type: "invoice.payment_failed",
      data: { object: { id: "in_3", subscription: "sub_consumer" } },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    const pastDue = coreLog.find((r) => r.sql.includes("'past_due'"));
    expect(pastDue).toBeDefined();
    expect(pastDue!.binds).toContain("sub_consumer");
    await new Promise((r) => setTimeout(r, 0));
    expect(sendPaymentFailedEmail).toHaveBeenCalledWith("user@example.com");
  });

  it("emails the user on customer.subscription.trial_will_end", async () => {
    instrumentCore();
    instrumentAudit();
    const { sendTrialEndingEmail } = jest.requireMock("@/lib/email") as {
      sendTrialEndingEmail: jest.Mock;
    };
    verifyStripeSignature.mockReturnValue({
      id: "evt_trial_end",
      type: "customer.subscription.trial_will_end",
      data: {
        object: {
          id: "sub_consumer",
          customer: "cus_consumer",
          status: "trialing",
          trial_end: 1_700_000_000,
          items: { data: [] },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendTrialEndingEmail).toHaveBeenCalledWith(
      "user@example.com",
      expect.any(String),
      expect.any(String),
    );
  });

  it("returns 500 and does NOT mark the event processed when a handler throws", async () => {
    instrumentCore();
    instrumentAudit();
    const auditStmt = env.DB_AUDIT._stmt;
    // The subscription upsert write fails — the whole envelope must fail so
    // Stripe retries it. Marking it processed anyway would silently drop state.
    env.DB_CORE._stmt.run.mockRejectedValue(new Error("D1 write failed"));
    verifyStripeSignature.mockReturnValue({
      id: "evt_handler_err",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_x", customer: "cus_x", status: "active", trial_end: null,
          canceled_at: null,
          items: { data: [{ price: { id: "price_consumer_m" }, current_period_end: 1_705_000_000 }] },
        },
      },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(500);
    // recordProcessed (the INSERT INTO webhook_events) must not have run.
    expect(auditStmt.run).not.toHaveBeenCalled();
    // The queue mirror must not have fired either — it observes processed events.
    expect(env.STRIPE_QUEUE.send).not.toHaveBeenCalled();
  });

  it("returns 500 when recordProcessed itself fails (renewal email has no dedup — Stripe must retry)", async () => {
    instrumentCore();
    const auditStmt = env.DB_AUDIT._stmt;
    env.DB_AUDIT.prepare.mockImplementation(() => auditStmt);
    auditStmt.bind.mockReturnValue(auditStmt);
    auditStmt.first.mockResolvedValue(null);      // not a duplicate
    auditStmt.run.mockRejectedValue(new Error("audit D1 down")); // recordProcessed fails
    verifyStripeSignature.mockReturnValue({
      id: "evt_record_fail",
      type: "charge.captured",
      data: { object: {} },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));
    expect(res.status).toBe(500);
  });

  it("still returns 200 when the queue mirror fails — canonical state already committed", async () => {
    instrumentCore();
    instrumentAudit();
    env.STRIPE_QUEUE.send = jest.fn().mockRejectedValue(new Error("queue down"));
    verifyStripeSignature.mockReturnValue({
      id: "evt_mirror_fail",
      type: "charge.captured",
      data: { object: {} },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    env.STRIPE_QUEUE.send = jest.fn().mockResolvedValue(undefined);
  });

  it("duplicate events do not re-enqueue to the mirror queue", async () => {
    instrumentCore();
    instrumentAudit({ alreadySeen: true });
    verifyStripeSignature.mockReturnValue({
      id: "evt_dup2",
      type: "customer.subscription.created",
      data: { object: { id: "sub_x", customer: "cus_x", status: "active", items: { data: [] } } },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));

    expect(res.status).toBe(200);
    expect(env.STRIPE_QUEUE.send).not.toHaveBeenCalled();
  });

  it("ignores unknown event types but still records them as processed", async () => {
    const coreLog = instrumentCore();
    const auditStmt = env.DB_AUDIT._stmt;
    instrumentAudit();
    verifyStripeSignature.mockReturnValue({
      id: "evt_unknown",
      type: "charge.captured", // not in the switch
      data: { object: {} },
    });

    const { POST } = await import("@/app/api/webhooks/stripe/route");
    const res = await POST(buildRequest({}));
    expect(res.status).toBe(200);
    // No subscription writes from an unknown type.
    expect(coreLog.find((r) => r.sql.includes("INSERT INTO subscriptions"))).toBeUndefined();
    // But it WAS recorded so a Stripe retry no-ops.
    expect(auditStmt.run).toHaveBeenCalled();
  });
});
