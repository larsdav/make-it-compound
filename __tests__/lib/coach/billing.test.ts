/**
 * Unit tests for lib/coach/billing.ts price-id classification and the
 * client-limit lookup. These are the source of truth for how the Stripe
 * webhook routes coach events vs consumer events.
 */

import { coachPlanForPriceId, coachPriceIdForPlan, COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import { clientLimitForPlan } from "@/lib/coach/limits";

beforeEach(() => {
  process.env.STRIPE_COACH_STARTER_PRICE_ID = "price_starter";
  process.env.STRIPE_COACH_GROWTH_PRICE_ID  = "price_growth";
  process.env.STRIPE_COACH_PRO_PRICE_ID     = "price_pro";
});

describe("coachPlanForPriceId", () => {
  it("maps each configured price id to its plan", () => {
    expect(coachPlanForPriceId("price_starter")).toBe("starter");
    expect(coachPlanForPriceId("price_growth")).toBe("growth");
    expect(coachPlanForPriceId("price_pro")).toBe("pro");
  });

  it("returns null for unrelated or missing ids", () => {
    expect(coachPlanForPriceId("price_consumer_monthly")).toBeNull();
    expect(coachPlanForPriceId(null)).toBeNull();
    expect(coachPlanForPriceId(undefined)).toBeNull();
    expect(coachPlanForPriceId("")).toBeNull();
  });
});

describe("coachPriceIdForPlan", () => {
  it("round-trips through coachPlanForPriceId", () => {
    for (const plan of ["starter", "growth", "pro"] as const) {
      const id = coachPriceIdForPlan(plan);
      expect(id).toBeTruthy();
      expect(coachPlanForPriceId(id)).toBe(plan);
    }
  });

  it("returns null when the env var isn't configured", () => {
    delete process.env.STRIPE_COACH_PRO_PRICE_ID;
    expect(coachPriceIdForPlan("pro")).toBeNull();
  });
});

describe("clientLimitForPlan", () => {
  it("returns the documented client caps", () => {
    expect(clientLimitForPlan("starter")).toBe(10);
    expect(clientLimitForPlan("growth")).toBe(30);
    expect(clientLimitForPlan("pro")).toBeGreaterThanOrEqual(10_000);
  });
});

describe("COACH_PLAN_DISPLAY", () => {
  it("matches the documented pricing (79/159/299 USD, 2026-06-12 repricing)", () => {
    expect(COACH_PLAN_DISPLAY.starter.priceUsd).toBe(79);
    expect(COACH_PLAN_DISPLAY.growth.priceUsd).toBe(159);
    expect(COACH_PLAN_DISPLAY.pro.priceUsd).toBe(299);
  });
});
