/**
 * lib/iap — the purchase-surface visibility rule + the Android plan-option
 * plumbing. The visibility contract keeps IAP hidden from anyone who must
 * never see it: covered users (sponsor/household — double-billing risk) and
 * live paying subscribers on any provider. Since Part 2 G4, BOTH store
 * platforms are purchasable; Android options must carry the Play base-plan
 * offer token or the purchase call can't be built.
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
  it("is available on Android (Play Billing, Part 2 G4) with the same coverage rules", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "android" } }));
    const mod = await import("../../lib/iap");
    expect(mod.isIapAvailable).toBe(true);
    expect(mod.canPurchaseSubscription({ subscription: null })).toBe(true);
    expect(mod.canPurchaseSubscription({ subscription: null, householdCovered: true })).toBe(false);
    expect(
      mod.canPurchaseSubscription({ subscription: sub({ billingProvider: "google", status: "active" }) }),
    ).toBe(false);
    vi.doUnmock("react-native");
  });
});

describe("loadPlanOptions (Android)", () => {
  it("classifies (productId, basePlanId) offers and carries the offer token", async () => {
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "android" } }));
    const iap = await import("expo-iap");
    vi.mocked(iap.fetchProducts).mockResolvedValue([
      {
        id: "base",
        subscriptionOffers: [
          { basePlanIdAndroid: "monthly", offerTokenAndroid: "tok-bm", displayPrice: "$9.99" },
          { basePlanIdAndroid: "annual",  offerTokenAndroid: "tok-ba", displayPrice: "$99.00" },
        ],
      },
      {
        id: "plus",
        subscriptionOffers: [
          { basePlanIdAndroid: "monthly", offerTokenAndroid: "tok-pm", displayPrice: "$16.99" },
          // Unknown base plan → dropped, never guessed.
          { basePlanIdAndroid: "weekly", offerTokenAndroid: "tok-x", displayPrice: "$1.00" },
        ],
      },
    ] as never);
    const mod = await import("../../lib/iap");
    const options = await mod.loadPlanOptions();
    expect(options).toEqual([
      { sku: "base", plan: "monthly", tier: "base", displayPrice: "$9.99",  offerToken: "tok-bm" },
      { sku: "base", plan: "annual",  tier: "base", displayPrice: "$99.00", offerToken: "tok-ba" },
      { sku: "plus", plan: "monthly", tier: "plus", displayPrice: "$16.99", offerToken: "tok-pm" },
    ]);
    vi.doUnmock("react-native");
  });
});
