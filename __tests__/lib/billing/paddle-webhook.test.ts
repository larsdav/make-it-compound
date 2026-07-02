/**
 * Unit tests for the Paddle provider's inbound webhook parsing:
 *   • Paddle-Signature HMAC verification (valid passes, tampered rejects)
 *   • event_type → CanonicalBillingEvent mapping + price classification
 *
 * Note: parseWebhook performs NO network calls (verify + JSON parse only), so no
 * Paddle API mocking is needed. The provider verifies via Web Crypto
 * (crypto.subtle); we sign fixtures here with node:crypto using the identical
 * HMAC-SHA256 over `${ts}:${rawBody}`.
 */

import crypto from "node:crypto";
import { PaddleBillingProvider } from "@/lib/billing/providers/paddle";

const SECRET = "pdl_ntfset_unit_secret";

// Default `ts` is NOW — the provider rejects timestamps outside a 5-min
// tolerance (replay protection), so fixtures must sign with a current time.
// Pass an explicit `ts` to exercise the stale/replay rejection path.
function sign(rawBody: string, ts: string = String(Math.floor(Date.now() / 1000))): string {
  const h1 = crypto.createHmac("sha256", SECRET).update(`${ts}:${rawBody}`).digest("hex");
  return `ts=${ts};h1=${h1}`;
}
function headers(sig: string): Headers {
  return new Headers({ "Paddle-Signature": sig });
}

beforeAll(() => {
  process.env.PADDLE_WEBHOOK_SECRET = SECRET;
  process.env.PADDLE_MONTHLY_PRICE_ID = "pri_monthly";
  process.env.PADDLE_ANNUAL_PRICE_ID = "pri_annual";
  process.env.PADDLE_PLUS_MONTHLY_PRICE_ID = "pri_plus_monthly";
  process.env.PADDLE_PLUS_ANNUAL_PRICE_ID = "pri_plus_annual";
  process.env.PADDLE_COACH_STARTER_PRICE_ID = "pri_coach_starter";
  process.env.PADDLE_COACH_SEAT_PRICE_ID = "pri_seat";
});

const provider = new PaddleBillingProvider();

describe("PaddleBillingProvider.parseWebhook — signature", () => {
  it("rejects a tampered signature", async () => {
    const body = JSON.stringify({ event_type: "subscription.updated", data: {} });
    await expect(provider.parseWebhook(body, headers("ts=1700000000;h1=deadbeef")))
      .rejects.toThrow();
  });

  it("rejects a missing header", async () => {
    const body = JSON.stringify({ event_type: "subscription.updated", data: {} });
    await expect(provider.parseWebhook(body, new Headers())).rejects.toThrow();
  });

  it("accepts a valid signature", async () => {
    const body = JSON.stringify({ event_id: "evt_x", event_type: "ping", data: {} });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.eventId).toBe("evt_x");
    expect(evt.kind).toBe("unhandled");
  });

  it("rejects a stale timestamp even with a valid HMAC (replay window)", async () => {
    const body = JSON.stringify({ event_id: "evt_old", event_type: "ping", data: {} });
    // Correctly signed, but the ts is ~30 min old — outside the 5-min tolerance.
    const staleTs = String(Math.floor(Date.now() / 1000) - 30 * 60);
    await expect(provider.parseWebhook(body, headers(sign(body, staleTs))))
      .rejects.toThrow(/tolerance/);
  });
});

describe("PaddleBillingProvider.parseWebhook — mapping", () => {
  it("subscription.created → subscription_upsert (consumer, plan + status mapped)", async () => {
    const body = JSON.stringify({
      event_id: "evt_1",
      event_type: "subscription.created",
      occurred_at: "2026-06-15T00:00:00Z",
      data: {
        id: "sub_1",
        customer_id: "ctm_1",
        status: "trialing",
        items: [{ price: { id: "pri_monthly" }, quantity: 1 }],
        current_billing_period: { ends_at: "2026-07-15T00:00:00Z" },
        custom_data: { mic_user_id: "u-1", mic_plan: "monthly" },
      },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("subscription_upsert");
    if (evt.kind !== "subscription_upsert") return;
    expect(evt.created).toBe(true);
    expect(evt.subscription.productKind).toBe("consumer");
    expect(evt.subscription.plan).toBe("monthly");
    expect(evt.subscription.tier).toBe("base"); // base price → base tier
    expect(evt.subscription.status).toBe("trialing");
    expect(evt.subscription.customerRef).toBe("ctm_1");
    expect(evt.subscription.subscriptionRef).toBe("sub_1");
    expect(evt.subscription.currentPeriodEndsAt).toBe("2026-07-15T00:00:00Z");
    expect(evt.subscription.metadata.mic_user_id).toBe("u-1");
  });

  it("classifies a Plus price id → consumer + tier 'plus' (cycle preserved)", async () => {
    const body = JSON.stringify({
      event_id: "evt_plus",
      event_type: "subscription.created",
      occurred_at: "2026-06-24T00:00:00Z",
      data: {
        id: "sub_plus",
        customer_id: "ctm_plus",
        status: "active",
        items: [{ price: { id: "pri_plus_annual" }, quantity: 1 }],
        current_billing_period: { ends_at: "2027-06-24T00:00:00Z" },
        custom_data: { mic_user_id: "u-plus" },
      },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("subscription_upsert");
    if (evt.kind !== "subscription_upsert") return;
    expect(evt.subscription.productKind).toBe("consumer");
    expect(evt.subscription.plan).toBe("annual"); // billing cycle preserved
    expect(evt.subscription.tier).toBe("plus");   // tier derived from the Plus price id
  });

  it("treats an empty/unset PADDLE_PLUS_* env as no match (defends the placeholder default)", async () => {
    const prev = process.env.PADDLE_PLUS_MONTHLY_PRICE_ID;
    process.env.PADDLE_PLUS_MONTHLY_PRICE_ID = ""; // wrangler placeholder before launch
    try {
      const body = JSON.stringify({
        event_id: "evt_base2",
        event_type: "subscription.created",
        occurred_at: "2026-06-24T00:00:00Z",
        data: {
          id: "sub_base2", customer_id: "ctm_base2", status: "active",
          items: [{ price: { id: "pri_monthly" }, quantity: 1 }],
          custom_data: { mic_user_id: "u-2" },
        },
      });
      const evt = await provider.parseWebhook(body, headers(sign(body)));
      if (evt.kind !== "subscription_upsert") throw new Error("expected upsert");
      expect(evt.subscription.tier).toBe("base"); // empty Plus env never spuriously matches
    } finally {
      process.env.PADDLE_PLUS_MONTHLY_PRICE_ID = prev;
    }
  });

  it("skips the seat add-on item when picking the plan price (coach)", async () => {
    const body = JSON.stringify({
      event_id: "evt_2",
      event_type: "subscription.updated",
      occurred_at: "2026-06-15T00:00:00Z",
      data: {
        id: "sub_2",
        customer_id: "ctm_2",
        status: "active",
        // seat item first — must NOT be chosen as the plan price.
        items: [
          { price: { id: "pri_seat" }, quantity: 3 },
          { price: { id: "pri_coach_starter" }, quantity: 1 },
        ],
        scheduled_change: { action: "cancel", effective_at: "2026-07-01T00:00:00Z" },
        custom_data: { coach_id: "coach-1" },
      },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("subscription_upsert");
    if (evt.kind !== "subscription_upsert") return;
    expect(evt.subscription.productKind).toBe("coach");
    expect(evt.subscription.plan).toBe("starter");
    expect(evt.subscription.cancelAtPeriodEnd).toBe(true);
    expect(evt.subscription.cancelAt).toBe("2026-07-01T00:00:00Z");
  });

  it("subscription.canceled → subscription_deleted (status + cancelledAt)", async () => {
    const body = JSON.stringify({
      event_id: "evt_3",
      event_type: "subscription.canceled",
      occurred_at: "2026-06-15T12:00:00Z",
      data: { id: "sub_3", customer_id: "ctm_3", status: "canceled",
        items: [{ price: { id: "pri_monthly" } }] },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("subscription_deleted");
    if (evt.kind !== "subscription_deleted") return;
    expect(evt.subscription.status).toBe("cancelled");
    expect(evt.subscription.cancelledAt).toBe("2026-06-15T12:00:00Z");
  });

  it("transaction.completed → payment_succeeded with renewal flag from origin", async () => {
    const body = JSON.stringify({
      event_id: "evt_4",
      event_type: "transaction.completed",
      data: { id: "txn_1", subscription_id: "sub_4", origin: "subscription_recurring",
        billing_period: { ends_at: "2026-08-15T00:00:00Z" } },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("payment_succeeded");
    if (evt.kind !== "payment_succeeded") return;
    expect(evt.subscriptionRef).toBe("sub_4");
    expect(evt.currentPeriodEndsAt).toBe("2026-08-15T00:00:00Z");
    expect(evt.isRenewalCycle).toBe(true);
  });

  it("first-charge transaction.completed is NOT a renewal", async () => {
    const body = JSON.stringify({
      event_id: "evt_5",
      event_type: "transaction.completed",
      data: { id: "txn_2", subscription_id: "sub_5", origin: "subscription_create" },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    if (evt.kind !== "payment_succeeded") throw new Error("wrong kind");
    expect(evt.isRenewalCycle).toBe(false);
  });

  it("transaction.payment_failed → payment_failed", async () => {
    const body = JSON.stringify({
      event_id: "evt_6",
      event_type: "transaction.payment_failed",
      data: { id: "txn_3", subscription_id: "sub_6" },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("payment_failed");
    if (evt.kind !== "payment_failed") return;
    expect(evt.subscriptionRef).toBe("sub_6");
    expect(evt.invoiceRef).toBe("txn_3");
  });

  it("adjustment.updated for a REJECTED refund → refund_rejected", async () => {
    const body = JSON.stringify({
      event_id: "evt_adj_1",
      event_type: "adjustment.updated",
      data: { id: "adj_1", action: "refund", status: "rejected", transaction_id: "txn_9", subscription_id: "sub_9" },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("refund_rejected");
    if (evt.kind !== "refund_rejected") return;
    expect(evt.adjustmentRef).toBe("adj_1");
    expect(evt.transactionRef).toBe("txn_9");
    expect(evt.subscriptionRef).toBe("sub_9");
  });

  it("adjustment.updated for a REVERSED refund → refund_rejected", async () => {
    const body = JSON.stringify({
      event_id: "evt_adj_2",
      event_type: "adjustment.updated",
      data: { id: "adj_2", action: "refund", status: "reversed", transaction_id: "txn_9", subscription_id: "sub_9" },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("refund_rejected");
  });

  it("adjustment.updated for an APPROVED refund → unhandled (no false alert)", async () => {
    const body = JSON.stringify({
      event_id: "evt_adj_3",
      event_type: "adjustment.updated",
      data: { id: "adj_3", action: "refund", status: "approved", transaction_id: "txn_9" },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("unhandled");
  });

  it("adjustment.updated for a rejected NON-refund (e.g. credit) → unhandled", async () => {
    const body = JSON.stringify({
      event_id: "evt_adj_4",
      event_type: "adjustment.updated",
      data: { id: "adj_4", action: "credit", status: "rejected", transaction_id: "txn_9" },
    });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("unhandled");
  });

  it("unknown event_type → unhandled", async () => {
    const body = JSON.stringify({ event_id: "evt_7", event_type: "report.created", data: {} });
    const evt = await provider.parseWebhook(body, headers(sign(body)));
    expect(evt.kind).toBe("unhandled");
  });
});

describe("PaddleBillingProvider.resolvePriceRef — outbound (Plus checkout)", () => {
  it("resolves the base price for a consumer plan with no/base tier", () => {
    expect(provider.resolvePriceRef({ kind: "consumer", plan: "monthly" })).toBe("pri_monthly");
    expect(provider.resolvePriceRef({ kind: "consumer", plan: "annual", tier: "base" })).toBe("pri_annual");
  });

  it("resolves the Plus price when tier is 'plus'", () => {
    expect(provider.resolvePriceRef({ kind: "consumer", plan: "monthly", tier: "plus" })).toBe("pri_plus_monthly");
    expect(provider.resolvePriceRef({ kind: "consumer", plan: "annual", tier: "plus" })).toBe("pri_plus_annual");
  });

  it("returns null for a Plus price when the env is an empty placeholder", () => {
    const prev = process.env.PADDLE_PLUS_ANNUAL_PRICE_ID;
    process.env.PADDLE_PLUS_ANNUAL_PRICE_ID = ""; // pre-launch placeholder
    try {
      expect(provider.resolvePriceRef({ kind: "consumer", plan: "annual", tier: "plus" })).toBeNull();
    } finally {
      process.env.PADDLE_PLUS_ANNUAL_PRICE_ID = prev;
    }
  });
});
