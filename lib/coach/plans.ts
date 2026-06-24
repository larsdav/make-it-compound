/**
 * Single source of truth for Compound for Coaches plan data.
 *
 * Every surface that displays or enforces coach pricing/limits derives from
 * `COACH_PLANS` here — there is intentionally NO other place that hard-codes
 * the $79/$159/$299 prices, the 10/30/unlimited caps, or the sponsored-seat
 * allotments:
 *
 *   - lib/coach/billing.ts   → COACH_PLAN_DISPLAY (keyed lookup for UI)
 *   - lib/coach/limits.ts    → clientLimitForPlan (numeric enforcement)
 *   - app/(main)/_home/pricing-constants.ts → COACH_TIERS (marketing cards)
 *
 * This file is deliberately dependency-free (no billing SDK, no env access) so
 * it can be imported by both the marketing bundle and server billing code
 * without bloat or cycles. The Paddle price IDs that these plans map to live
 * in `coachPriceIdForPlan` / `coachPlanForPriceId` (lib/coach/billing.ts);
 * billing math always uses the billing provider as the source of truth — these
 * values are for display + limit enforcement only.
 *
 * IMPORTANT: when prices change, update them HERE and verify the Paddle
 * products behind PADDLE_COACH_*_PRICE_ID match.
 */

import type { CoachSubscriptionPlan } from "@/lib/types/db";

export interface CoachPlan {
  /** Internal plan key — matches coach_subscriptions.plan + Paddle mapping. */
  plan:        CoachSubscriptionPlan;
  name:        string;
  priceUsd:    number;
  /** Numeric client cap enforced server-side (Pro is effectively unlimited). */
  clientLimit: number;
  /**
   * Sponsored client seats bundled into the base price (2026-06-12 repricing).
   * A sponsored seat covers a connected client's consumer subscription so the
   * client never sees a $9.99/mo bill. Seats beyond this count bill at
   * `COACH_SEAT_OVERAGE_USD` each via the seat add-on Paddle price.
   */
  includedSponsoredSeats: number;
  /** Lowercase inline label, e.g. "up to 10 clients". */
  clients:     string;
  /** Title-case label for pricing cards, e.g. "Up to 10 clients". */
  cap:         string;
  description: string;
  featured?:   boolean;
}

/** Ordered for display (Starter → Growth → Pro). */
export const COACH_PLANS: CoachPlan[] = [
  { plan: "starter", name: "Starter", priceUsd: 79,  clientLimit: 10,      includedSponsoredSeats: 10, clients: "up to 10 clients", cap: "Up to 10 clients", description: "Solo practitioners getting started — the app included for every client." },
  { plan: "growth",  name: "Growth",  priceUsd: 159, clientLimit: 30,      includedSponsoredSeats: 30, clients: "up to 30 clients", cap: "Up to 30 clients", description: "A growing book of business.", featured: true },
  { plan: "pro",     name: "Pro",     priceUsd: 299, clientLimit: 100_000, includedSponsoredSeats: 50, clients: "unlimited clients", cap: "Unlimited Clients", description: "Full practice with a team or large roster." },
];

/**
 * Price per sponsored client seat beyond the plan's included allotment,
 * USD/month. Billed as a quantity on the seat add-on Paddle price
 * (`PADDLE_COACH_SEAT_PRICE_ID`).
 *
 * PRICING FLOOR: never set this below $4. Per-active-client COGS runs
 * ≈$1.50–2.50/mo (Plaid $0.30/connected account × ~4 accounts + CF/AI/email),
 * and below $4 a roster of heavy 8-account users goes underwater after the
 * processor fee and support load.
 */
export const COACH_SEAT_OVERAGE_USD = 10;

/** Keyed lookup by plan enum. */
export const COACH_PLAN_BY_KEY: Record<CoachSubscriptionPlan, CoachPlan> = COACH_PLANS.reduce(
  (acc, p) => {
    acc[p.plan] = p;
    return acc;
  },
  {} as Record<CoachSubscriptionPlan, CoachPlan>,
);

/**
 * Paddle price-id ↔ plan mapping. Lives here (dep-free) so both
 * `lib/coach/billing.ts` and the cron email classifiers can consume it without
 * an import cycle. Re-exported from `lib/coach/billing.ts` for back-compat.
 * (The provider's own `resolvePriceRef` is the authoritative outbound path;
 * these helpers cover the reverse lookup used for plan-tier email copy.)
 */
export function coachPriceIdForPlan(plan: CoachSubscriptionPlan): string | null {
  switch (plan) {
    case "starter": return process.env.PADDLE_COACH_STARTER_PRICE_ID ?? null;
    case "growth":  return process.env.PADDLE_COACH_GROWTH_PRICE_ID  ?? null;
    case "pro":     return process.env.PADDLE_COACH_PRO_PRICE_ID     ?? null;
  }
}

/**
 * Paddle price id for the sponsored-seat add-on (one quantity-billed price
 * shared by all tiers at `COACH_SEAT_OVERAGE_USD`/seat). Null = seat billing
 * not configured; sponsorship beyond the included allotment is then blocked.
 */
export function coachSeatPriceId(env?: { PADDLE_COACH_SEAT_PRICE_ID?: string }): string | null {
  return env?.PADDLE_COACH_SEAT_PRICE_ID ?? process.env.PADDLE_COACH_SEAT_PRICE_ID ?? null;
}

/** Reverse lookup. Returns null when the price id isn't a coach plan. */
export function coachPlanForPriceId(priceId: string | null | undefined): CoachSubscriptionPlan | null {
  if (!priceId) return null;
  for (const p of COACH_PLANS) {
    if (priceId === coachPriceIdForPlan(p.plan)) return p.plan;
  }
  return null;
}
