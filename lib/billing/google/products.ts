/**
 * Google Play product catalog — WEB MIRROR.
 *
 * packages/shared/iap.ts is the CANONICAL source of truth (the Android
 * PlanPicker loads exactly these subscription products from Play Billing);
 * this file is its exact mirror for server code, following the
 * lib/billing/apple/products.ts ↔ packages/shared/iap.ts pattern — the two
 * files cannot import each other (packages/shared is not a resolvable
 * dependency of the web app; mobile can't reach lib/). Edit shared FIRST,
 * then mirror here. The jest guard
 * (packages/shared/__tests__/iap-sync.test.ts, runs in the root suite) fails
 * if the two ever diverge.
 *
 * Play's product model is THREE-level (subscription → base plans → offers):
 * classification keys on the `(productId, basePlanId)` pair, never a flat
 * product id.
 */

import type { StoreProduct } from "../apple/products";

export type { StorePlan, StoreTier, StoreProduct, BillingProviderKind } from "../apple/products";

/**
 * Google Play subscriptions — two products (`base`, `plus`), each with
 * `monthly` + `annual` auto-renewing base plans at web-parity prices.
 * Ids are immutable + never reusable once created in Play Console.
 */
export const GOOGLE_PLAY_PRODUCTS: Readonly<Record<string, StoreProduct>> = {
  "base:monthly": { plan: "monthly", tier: "base" },
  "base:annual":  { plan: "annual",  tier: "base" },
  "plus:monthly": { plan: "monthly", tier: "plus" },
  "plus:annual":  { plan: "annual",  tier: "plus" },
};

/** The subscription product ids (mirrors what mobile requests from Play). */
export const GOOGLE_PLAY_SKUS: readonly string[] = Array.from(
  new Set(Object.keys(GOOGLE_PLAY_PRODUCTS).map((key) => key.split(":")[0] ?? key)),
);

/**
 * Classify a Play `(productId, basePlanId)` pair → plan/tier, or null when
 * the pair is not ours. The Google sync treats null as an UNCLASSIFIED
 * product: dropped + alerted, never guessed into a row (mirrors the Paddle
 * `productKind==='unknown'` contract).
 */
export function classifyGooglePlayProduct(
  productId: string | null | undefined,
  basePlanId: string | null | undefined,
): StoreProduct | null {
  if (!productId || !basePlanId) return null;
  return GOOGLE_PLAY_PRODUCTS[`${productId}:${basePlanId}`] ?? null;
}
