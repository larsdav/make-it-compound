/**
 * Tests for schemas/domain/subscription.ts.
 *
 * RLS itself can only be verified against a real Postgres instance; these
 * tests cover the pure data validation surface that the app uses to
 * interpret subscription state.
 */

import {
  subscriptionPlanSchema,
  subscriptionStatusSchema,
  subscriptionSchema,
  canAccessApp,
  TRIAL_DAYS,
  TRIAL_REMINDER_DAYS_BEFORE,
} from "@/schemas/domain/subscription";

describe("subscriptionPlanSchema", () => {
  it("accepts the four plan values", () => {
    for (const v of ["legacy_free", "free_trial", "monthly", "annual"]) {
      expect(subscriptionPlanSchema.safeParse(v).success).toBe(true);
    }
  });

  it("rejects unknown plan values", () => {
    expect(subscriptionPlanSchema.safeParse("weekly").success).toBe(false);
    expect(subscriptionPlanSchema.safeParse("").success).toBe(false);
  });
});

describe("subscriptionStatusSchema", () => {
  it("accepts the five status values", () => {
    for (const v of ["trialing", "active", "past_due", "cancelled", "paused"]) {
      expect(subscriptionStatusSchema.safeParse(v).success).toBe(true);
    }
  });

  it("rejects unknown statuses", () => {
    expect(subscriptionStatusSchema.safeParse("expired").success).toBe(false);
  });
});

describe("canAccessApp", () => {
  it("grants access for trialing and active", () => {
    expect(canAccessApp("trialing")).toBe(true);
    expect(canAccessApp("active")).toBe(true);
  });

  it("blocks access for past_due, cancelled, paused", () => {
    expect(canAccessApp("past_due")).toBe(false);
    expect(canAccessApp("cancelled")).toBe(false);
    expect(canAccessApp("paused")).toBe(false);
  });
});

describe("subscriptionSchema", () => {
  const minValid = {
    id:                     "11111111-1111-4111-8111-111111111111",
    user_id:                "22222222-2222-4222-8222-222222222222",
    billing_customer_ref:     null,
    billing_subscription_ref: null,
    plan:                   "legacy_free" as const,
    status:                 "active"      as const,
    trial_ends_at:          null,
    current_period_ends_at: null,
    cancelled_at:           null,
    created_at:             "2026-01-01T00:00:00Z",
    updated_at:             "2026-01-01T00:00:00Z",
  };

  it("accepts a minimal legacy_free row", () => {
    expect(subscriptionSchema.safeParse(minValid).success).toBe(true);
  });

  it("accepts a trialing row with trial_ends_at + stripe ids", () => {
    const trialing = {
      ...minValid,
      plan:                   "free_trial" as const,
      status:                 "trialing"   as const,
      billing_customer_ref:     "cus_test",
      billing_subscription_ref: "sub_test",
      trial_ends_at:          "2026-02-01T00:00:00Z",
    };
    expect(subscriptionSchema.safeParse(trialing).success).toBe(true);
  });

  it("rejects rows with non-uuid user_id", () => {
    expect(subscriptionSchema.safeParse({ ...minValid, user_id: "not-a-uuid" }).success).toBe(false);
  });

  it("rejects unknown plan / status", () => {
    expect(subscriptionSchema.safeParse({ ...minValid, plan: "weekly" }).success).toBe(false);
    expect(subscriptionSchema.safeParse({ ...minValid, status: "expired" }).success).toBe(false);
  });

  it("rejects malformed timestamps", () => {
    expect(subscriptionSchema.safeParse({ ...minValid, created_at: "yesterday" }).success).toBe(false);
  });
});

describe("trial constants", () => {
  it("TRIAL_DAYS is 14 (card-required auto-convert; cost lever, 2026-06-24)", () => {
    expect(TRIAL_DAYS).toBe(14);
  });

  it("TRIAL_REMINDER_DAYS_BEFORE is 3 per spec", () => {
    expect(TRIAL_REMINDER_DAYS_BEFORE).toBe(3);
  });
});
