/**
 * Paddle webhook × store-billed rows (migration 0149) — the OTHER half of
 * single-writer-per-provider: a Paddle subscription event must never clobber
 * a LIVE Apple/Google-billed row, and MAY take over a lapsed one (win-back
 * via web checkout restamps billing_provider='paddle').
 *
 * Kept separate from paddle.test.ts: this suite needs per-SQL control of the
 * consumer-upsert read sequence, which is simpler with a dedicated D1 fake.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import type { CanonicalSubscriptionData } from "@/lib/billing/provider";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const parseWebhook = jest.fn();
jest.mock("@/lib/billing", () => ({
  getBillingProvider: () => ({ id: "paddle", parseWebhook }),
}));

jest.mock("@/lib/coach/billing", () => ({ clientLimitForPlan: () => 10 }));

const writeAuditLog = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ writeAuditLog: (...a: unknown[]) => writeAuditLog(...a) }));

const notify = jest.fn().mockResolvedValue("notif-1");
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));

const invalidateHouseholdGateCaches = jest.fn().mockResolvedValue(undefined);
const invalidateGateCache = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/subscription", () => ({
  invalidateHouseholdGateCaches: (...a: unknown[]) => invalidateHouseholdGateCaches(...a),
  invalidateGateCache:           (...a: unknown[]) => invalidateGateCache(...a),
}));

const grantReferralRewardIfEligible = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/referrals", () => ({
  grantReferralRewardIfEligible: (...a: unknown[]) => grantReferralRewardIfEligible(...a),
  applyDeferredReferrerRewards:  jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/billing/cancellation-lifecycle", () => ({
  applyCancellationLifecycle: jest.fn().mockResolvedValue(undefined),
  applyReactivationLifecycle: jest.fn().mockResolvedValue({ expired: false, needsPlaidReconnect: false }),
}));

// ── DB_CORE fake with per-SQL first() routing + run log ────────────────────

interface Run { sql: string; binds: unknown[] }
let runs: Run[] = [];
let providerRowResult: { billing_provider: string; status: string } | null = null;

function installCoreFake() {
  (env.DB_CORE as unknown as { prepare: unknown }).prepare = ((sql: string) => {
    const stmt = {
      binds: [] as unknown[],
      bind(...b: unknown[]) { stmt.binds = b; return stmt; },
      async first() {
        if (sql.includes("WHERE billing_customer_ref") && sql.includes("cancel_at_period_end")) {
          // existingRow read — resolve the user.
          return { user_id: "user-1", plan: "monthly", status: "active", cancel_at_period_end: 0 };
        }
        if (sql.includes("SELECT billing_provider, status FROM subscriptions WHERE user_id")) {
          return providerRowResult;
        }
        return null;
      },
      async run() { runs.push({ sql, binds: stmt.binds }); return { success: true, meta: { changes: 1 } }; },
      async all() { return { results: [], success: true, meta: {} }; },
    };
    return stmt;
  }) as never;
}

function consumerUpsertEvent(): unknown {
  const subscription: CanonicalSubscriptionData = {
    productKind: "consumer", priceRef: "pri_x", plan: "monthly", tier: "base", status: "active",
    customerRef: "cus_1", subscriptionRef: "sub_paddle_1",
    currentPeriodEndsAt: "2026-08-15T00:00:00.000Z", trialEndsAt: null, cancelledAt: null,
    cancelAtPeriodEnd: false, cancelAt: null, metadata: {},
  };
  return {
    kind: "subscription_upsert", created: false, subscription,
    eventId: `evt_${Math.random()}`, eventType: "subscription.updated", rawBody: "{}",
  };
}

async function post() {
  const { POST } = await import("@/app/api/webhooks/paddle/route");
  return POST(new NextRequest("http://localhost/api/webhooks/paddle", {
    method: "POST", body: "{}",
    headers: { "Content-Type": "application/json", "paddle-signature": "ts=1;h1=sig" },
  }));
}

const subscriptionInsert = () => runs.find((r) => r.sql.includes("INSERT INTO subscriptions"));

beforeEach(() => {
  jest.clearAllMocks();
  runs = [];
  providerRowResult = null;
  installCoreFake();
  parseWebhook.mockResolvedValue(consumerUpsertEvent());
  env.DB_AUDIT._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_AUDIT._stmt.first.mockResolvedValue(null);
});

describe("Paddle webhook store-billed guard", () => {
  it("drops the upsert when the user's row is a LIVE apple-billed sub", async () => {
    providerRowResult = { billing_provider: "apple", status: "active" };
    const res = await post();
    expect(res.status).toBe(200); // acked — a human resolves via the Sentry alert
    expect(subscriptionInsert()).toBeUndefined();
  });

  it.each(["active", "trialing", "past_due", "paused"])(
    "treats store status %s as live (guarded)",
    async (status) => {
      providerRowResult = { billing_provider: "apple", status };
      await post();
      expect(subscriptionInsert()).toBeUndefined();
    },
  );

  it("takes over a LAPSED apple row (win-back) and restamps provider='paddle'", async () => {
    providerRowResult = { billing_provider: "apple", status: "cancelled" };
    const res = await post();
    expect(res.status).toBe(200);
    const ins = subscriptionInsert();
    expect(ins).toBeDefined();
    expect(ins!.sql).toContain("billing_provider         = 'paddle'");
  });

  it("writes normally when the row is paddle-billed (no behavior change)", async () => {
    providerRowResult = { billing_provider: "paddle", status: "active" };
    await post();
    expect(subscriptionInsert()).toBeDefined();
  });

  it("writes normally when the user has no row yet", async () => {
    providerRowResult = null;
    await post();
    expect(subscriptionInsert()).toBeDefined();
  });
});
