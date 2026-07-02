/**
 * Tests for lib/coach/payments-access.ts — the v1 coach-payments gate:
 *   - the master kill-switch (COACH_PAYMENTS_ENABLED) parsing (on by default;
 *     only explicit falsey values disable it)
 *   - the Pro-plan gate (active/trialing Pro coach passes; other plans + lapsed
 *     subs are gated out; the kill-switch short-circuits before the DB read)
 */

const getCoachSubscriptionState = jest.fn();
jest.mock("@/lib/coach/billing", () => ({
  getCoachSubscriptionState: (...a: unknown[]) => getCoachSubscriptionState(...a),
}));

import {
  coachPaymentsFeatureEnabled,
  coachCanUsePayments,
} from "@/lib/coach/payments-access";

const state = (over: Record<string, unknown> = {}) => ({
  hasActive: true, status: "active", plan: "pro",
  clientLimit: 100_000, currentPeriodEndsAt: null, trialEndsAt: null, ...over,
});

beforeEach(() => jest.clearAllMocks());

describe("coachPaymentsFeatureEnabled", () => {
  it("defaults to enabled when unset", () => {
    expect(coachPaymentsFeatureEnabled({})).toBe(true);
    expect(coachPaymentsFeatureEnabled(undefined)).toBe(true);
  });

  it("stays enabled for truthy/unrecognized values", () => {
    for (const v of ["true", "1", "yes", "on", "anything"]) {
      expect(coachPaymentsFeatureEnabled({ COACH_PAYMENTS_ENABLED: v })).toBe(true);
    }
  });

  it("disables only on explicit falsey values", () => {
    for (const v of ["false", "0", "no", "off", "FALSE", " Off "]) {
      expect(coachPaymentsFeatureEnabled({ COACH_PAYMENTS_ENABLED: v })).toBe(false);
    }
  });
});

describe("coachCanUsePayments", () => {
  it("allows an active Pro coach", async () => {
    getCoachSubscriptionState.mockResolvedValue(state());
    expect(await coachCanUsePayments("c1", {})).toBe(true);
  });

  it("allows a Pro coach on a live trial", async () => {
    getCoachSubscriptionState.mockResolvedValue(state({ status: "trialing" }));
    expect(await coachCanUsePayments("c1", {})).toBe(true);
  });

  it("denies a non-Pro plan (starter/growth)", async () => {
    getCoachSubscriptionState.mockResolvedValue(state({ plan: "starter" }));
    expect(await coachCanUsePayments("c1", {})).toBe(false);
    getCoachSubscriptionState.mockResolvedValue(state({ plan: "growth" }));
    expect(await coachCanUsePayments("c1", {})).toBe(false);
  });

  it("denies a lapsed subscription even on the Pro plan", async () => {
    getCoachSubscriptionState.mockResolvedValue(state({ hasActive: false }));
    expect(await coachCanUsePayments("c1", {})).toBe(false);
  });

  it("short-circuits on the kill-switch without a DB read", async () => {
    expect(await coachCanUsePayments("c1", { COACH_PAYMENTS_ENABLED: "false" })).toBe(false);
    expect(getCoachSubscriptionState).not.toHaveBeenCalled();
  });
});
