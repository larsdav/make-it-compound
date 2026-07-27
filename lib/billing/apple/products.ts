/**
 * Apple IAP product catalog — WEB MIRROR.
 *
 * packages/shared/iap.ts is the CANONICAL source of truth (the mobile
 * PlanPicker loads exactly those SKUs from StoreKit); this file is its exact
 * mirror for server code, following the lib/brand.ts ↔ packages/shared/brand.ts
 * pattern — the two files cannot import each other (packages/shared is not a
 * resolvable dependency of the web app; mobile can't reach lib/). Edit shared
 * FIRST, then mirror here. A jest guard
 * (packages/shared/__tests__/iap-sync.test.ts, runs in the root suite) fails
 * if the two ever diverge.
 */

/** Billing cycle of a store product — maps 1:1 onto `subscriptions.plan`. */
export type StorePlan = "monthly" | "annual";

/** Feature tier of a store product — maps 1:1 onto `subscriptions.plan_tier`. */
export type StoreTier = "base" | "plus";

/** Who bills a subscriptions row (`subscriptions.billing_provider`, 0149). */
export type BillingProviderKind = "paddle" | "apple" | "google";

export interface StoreProduct {
  plan: StorePlan;
  tier: StoreTier;
}

/**
 * Apple auto-renewable subscription products — one subscription group
 * ("Compound"), Plus ranked above Base (enables StoreKit crossgrade).
 * Product ids are immutable once live in App Store Connect.
 */
export const APPLE_IAP_PRODUCTS: Readonly<Record<string, StoreProduct>> = {
  "com.makeitcompound.app.base.monthly": { plan: "monthly", tier: "base" },
  "com.makeitcompound.app.base.annual":  { plan: "annual",  tier: "base" },
  "com.makeitcompound.app.plus.monthly": { plan: "monthly", tier: "plus" },
  "com.makeitcompound.app.plus.annual":  { plan: "annual",  tier: "plus" },
};

/** The SKU list (mirrors what mobile requests from StoreKit). */
export const APPLE_IAP_SKUS: readonly string[] = Object.keys(APPLE_IAP_PRODUCTS);

/**
 * Classify an Apple product id → plan/tier, or null when the id is not ours.
 * The Apple sync treats null as an UNCLASSIFIED product: dropped + alerted,
 * never guessed into a row (mirrors the Paddle `productKind==='unknown'`
 * contract).
 */
export function classifyAppleProduct(
  productId: string | null | undefined,
): StoreProduct | null {
  if (!productId) return null;
  return APPLE_IAP_PRODUCTS[productId] ?? null;
}
