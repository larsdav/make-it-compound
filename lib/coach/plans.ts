/**
 * Single source of truth for Compound for Coaches plan data.
 *
 * Every surface that displays or enforces coach pricing/limits derives from
 * `COACH_PLANS` here — there is intentionally NO other place that hard-codes
 * the $49/$99/$199 prices or the 10/30/unlimited caps:
 *
 *   - lib/coach/billing.ts   → COACH_PLAN_DISPLAY (keyed lookup for UI)
 *   - lib/coach/limits.ts    → clientLimitForPlan (numeric enforcement)
 *   - app/(main)/_home/pricing-constants.ts → COACH_TIERS (marketing cards)
 *
 * This file is deliberately dependency-free (no Stripe SDK, no env access) so
 * it can be imported by both the marketing bundle and server billing code
 * without bloat or cycles. The Stripe price IDs that these plans map to live
 * in `coachPriceIdForPlan` / `coachPlanForPriceId` (lib/coach/billing.ts);
 * billing math always uses Stripe as the source of truth — these values are
 * for display + limit enforcement only.
 *
 * IMPORTANT: when prices change, update them HERE and verify the Stripe
 * products behind STRIPE_COACH_*_PRICE_ID match.
 */

import type { CoachSubscriptionPlan } from "@/lib/types/db";

export interface CoachPlan {
  /** Internal plan key — matches coach_subscriptions.plan + Stripe mapping. */
  plan:        CoachSubscriptionPlan;
  name:        string;
  priceUsd:    number;
  /** Numeric client cap enforced server-side (Pro is effectively unlimited). */
  clientLimit: number;
  /** Lowercase inline label, e.g. "up to 10 clients". */
  clients:     string;
  /** Title-case label for pricing cards, e.g. "Up to 10 clients". */
  cap:         string;
  description: string;
  featured?:   boolean;
}

/** Ordered for display (Starter → Growth → Pro). */
export const COACH_PLANS: CoachPlan[] = [
  { plan: "starter", name: "Starter", priceUsd: 49,  clientLimit: 10,      clients: "up to 10 clients", cap: "Up to 10 clients", description: "Solo practitioners getting started." },
  { plan: "growth",  name: "Growth",  priceUsd: 99,  clientLimit: 30,      clients: "up to 30 clients", cap: "Up to 30 clients", description: "A growing book of business.", featured: true },
  { plan: "pro",     name: "Pro",     priceUsd: 199, clientLimit: 100_000, clients: "unlimited clients", cap: "Unlimited Clients", description: "Full practice with a team or large roster." },
];

/** Keyed lookup by plan enum. */
export const COACH_PLAN_BY_KEY: Record<CoachSubscriptionPlan, CoachPlan> = COACH_PLANS.reduce(
  (acc, p) => {
    acc[p.plan] = p;
    return acc;
  },
  {} as Record<CoachSubscriptionPlan, CoachPlan>,
);

/**
 * Stripe price-id ↔ plan mapping. Lives here (dep-free) so both
 * `lib/coach/billing.ts` and `lib/stripe.ts` can consume it without an
 * import cycle. Re-exported from `lib/coach/billing.ts` for back-compat.
 */
export function coachPriceIdForPlan(plan: CoachSubscriptionPlan): string | null {
  switch (plan) {
    case "starter": return process.env.STRIPE_COACH_STARTER_PRICE_ID ?? null;
    case "growth":  return process.env.STRIPE_COACH_GROWTH_PRICE_ID  ?? null;
    case "pro":     return process.env.STRIPE_COACH_PRO_PRICE_ID     ?? null;
  }
}

/** Reverse lookup. Returns null when the price id isn't a coach plan. */
export function coachPlanForPriceId(priceId: string | null | undefined): CoachSubscriptionPlan | null {
  if (!priceId) return null;
  for (const p of COACH_PLANS) {
    if (priceId === coachPriceIdForPlan(p.plan)) return p.plan;
  }
  return null;
}
