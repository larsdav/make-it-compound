/**
 * lib/iap — the purchase-surface visibility rule. This is the contract that
 * keeps IAP hidden from anyone who must never see it: Android builds (Play
 * anti-steering until Play Billing ships), covered users (sponsor/household —
 * double-billing risk), and live paying subscribers on any provider.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/react-native", () => ({ captureException: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.0.0" } } }));
vi.mock("../../lib/supabase", () => ({ getAccessToken: vi.fn().mockResolvedValue("t") }));
vi.mock("expo-iap", () => ({
  initConnection: vi.fn(),
  fetchProducts: vi.fn(),
  requestPurchase: vi.fn(),
  finishTransaction: vi.fn(),
  getAvailablePurchases: vi.fn(),
  purchaseUpdatedListener: vi.fn(() => ({ remove: vi.fn() })),
  purchaseErrorListener: vi.fn(() => ({ remove: vi.fn() })),
}));

import { canPurchaseSubscription, isIapAvailable } from "../../lib/iap";
import type { BootSubscription } from "@compound/shared";

const sub = (overrides: Partial<BootSubscription> = {}): BootSubscription => ({
  plan: "monthly",
  status: "active",
  trialEndsAt: null,
  currentPeriodEndsAt: null,
  billingProvider: "paddle",
  ...overrides,
});

afterEach(() => vi.resetModules());

describe("canPurchaseSubscription (iOS)", () => {
  it("is available on iOS", () => {
    expect(isIapAvailable).toBe(true);
  });

  it("shows for a user with no subscription row", () => {
    expect(canPurchaseSubscription({ subscription: null })).toBe(true);
  });

  it("shows during/after the local card-free trial (free_trial plan)", () => {
    expect(canPurchaseSubscription({ subscription: sub({ plan: "free_trial", status: "trialing" }) })).toBe(true);
    expect(canPurchaseSubscription({ subscription: sub({ plan: "free_trial", status: "cancelled" }) })).toBe(true);
  });

  it("shows for a fully cancelled sub (win-back)", () => {
    expect(canPurchaseSubscription({ subscription: sub({ status: "cancelled" }) })).toBe(true);
  });

  it.each(["active", "trialing", "past_due", "paused"] as const)(
    "hides for a live paid sub (%s) — manage, don't re-purchase",
    (status) => {
      expect(canPurchaseSubscription({ subscription: sub({ status }) })).toBe(false);
    },
  );

  it("hides for an Apple-billed live sub too (provider-blind)", () => {
    expect(
      canPurchaseSubscription({ subscription: sub({ billingProvider: "apple", status: "active" }) }),
    ).toBe(false);
  });

  it("hides when a coach sponsorship covers the user", () => {
    expect(
      canPurchaseSubscription({
        subscription: null,
        sponsorship: { status: "active", coachName: "Coach", covering: true },
      }),
    ).toBe(false);
  });

  it("hides when the household owner's sub covers the user (double-billing guard)", () => {
    expect(canPurchaseSubscription({ subscription: null, householdCovered: true })).toBe(false);
  });
});

describe("canPurchaseSubscription (Android)", () => {
  it("is ALWAYS hidden on Android until Play Billing ships (anti-steering)", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "android" } }));
    const mod = await import("../../lib/iap");
    expect(mod.isIapAvailable).toBe(false);
    expect(mod.canPurchaseSubscription({ subscription: null })).toBe(false);
    vi.doUnmock("react-native");
  });
});
