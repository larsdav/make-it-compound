/**
 * Unit tests for lib/stripe.ts — the price-id classifiers and the webhook
 * signature wrapper. These functions are called by the Stripe webhook on
 * every event and decide which subscription table to write; getting them
 * wrong corrupts billing state, so they're worth pinning down.
 */

import {
  planForPriceId,
  subscriptionKindForPriceId,
  verifyStripeSignature,
} from "@/lib/stripe";

describe("planForPriceId", () => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.STRIPE_MONTHLY_PRICE_ID = "price_monthly_123";
    process.env.STRIPE_ANNUAL_PRICE_ID  = "price_annual_456";
  });

  afterAll(() => {
    process.env = original;
  });

  it("returns 'monthly' for the configured monthly price id", () => {
    expect(planForPriceId("price_monthly_123")).toBe("monthly");
  });

  it("returns 'annual' for the configured annual price id", () => {
    expect(planForPriceId("price_annual_456")).toBe("annual");
  });

  it("returns null for unknown ids and nullish inputs", () => {
    expect(planForPriceId("price_unknown")).toBeNull();
    expect(planForPriceId(null)).toBeNull();
    expect(planForPriceId(undefined)).toBeNull();
    expect(planForPriceId("")).toBeNull();
  });
});

describe("subscriptionKindForPriceId", () => {
  beforeEach(() => {
    process.env.STRIPE_MONTHLY_PRICE_ID         = "price_consumer_m";
    process.env.STRIPE_ANNUAL_PRICE_ID          = "price_consumer_a";
    process.env.STRIPE_COACH_STARTER_PRICE_ID   = "price_coach_starter";
    process.env.STRIPE_COACH_GROWTH_PRICE_ID    = "price_coach_growth";
    process.env.STRIPE_COACH_PRO_PRICE_ID       = "price_coach_pro";
  });

  it("classifies consumer monthly + annual as 'consumer'", () => {
    expect(subscriptionKindForPriceId("price_consumer_m")).toBe("consumer");
    expect(subscriptionKindForPriceId("price_consumer_a")).toBe("consumer");
  });

  it("classifies all three coach plans as 'coach'", () => {
    expect(subscriptionKindForPriceId("price_coach_starter")).toBe("coach");
    expect(subscriptionKindForPriceId("price_coach_growth")).toBe("coach");
    expect(subscriptionKindForPriceId("price_coach_pro")).toBe("coach");
  });

  it("returns 'unknown' for unrecognised ids and nullish inputs", () => {
    expect(subscriptionKindForPriceId("price_nope")).toBe("unknown");
    expect(subscriptionKindForPriceId(null)).toBe("unknown");
    expect(subscriptionKindForPriceId(undefined)).toBe("unknown");
  });

  it("never overlaps consumer and coach for the same id", () => {
    const ids = [
      "price_consumer_m",
      "price_consumer_a",
      "price_coach_starter",
      "price_coach_growth",
      "price_coach_pro",
    ];
    for (const id of ids) {
      const kind = subscriptionKindForPriceId(id);
      expect(["consumer", "coach"]).toContain(kind);
    }
  });
});

describe("verifyStripeSignature — preconditions", () => {
  // We only test the precondition branches here. The actual SDK
  // signature verification (constructEvent) belongs to Stripe and is
  // exercised end-to-end by the webhook integration test, which mocks
  // verifyStripeSignature itself.

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY     = "sk_test_xxx";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_current";
    delete process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS;
  });

  it("throws when STRIPE_WEBHOOK_SECRET is not configured", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    await expect(verifyStripeSignature("body", "t=1,v1=sig")).rejects.toThrow(/STRIPE_WEBHOOK_SECRET/);
  });

  it("throws when the signature header is missing", async () => {
    await expect(verifyStripeSignature("body", null)).rejects.toThrow(/stripe-signature/i);
  });

  it("throws (does not silently accept) on a garbage signature with valid env", async () => {
    // No `t=…,v1=…` structure → Stripe SDK rejects → we re-throw.
    await expect(verifyStripeSignature("body", "not-a-valid-signature-header"))
      .rejects.toThrow();
  });
});
