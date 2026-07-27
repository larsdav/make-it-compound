/**
 * Store-billing (in-app purchase) product catalog — shared web ↔ mobile.
 *
 * CANONICAL source of truth for the App Store subscription products
 * (docs/apple-iap-plan.md Phase 1). The server classifies webhook/API
 * transactions with these (lib/billing/apple/products.ts re-exports); the
 * mobile PlanPicker requests exactly these SKUs from StoreKit. The two sides
 * MUST agree, which is why this lives in the shared package.
 *
 * Google Play Billing (Part 2) will extend this file with its
 * (productId, basePlanId) catalog — keep the Apple and Google maps separate;
 * classification keys differ per store.
 *
 * Price points mirror the web/Paddle prices EXACTLY (decision log #1 in
 * docs/apple-iap-plan.md): Base $9.99/mo · $99/yr, Plus $16.99/mo · $169/yr.
 * Prices themselves live in App Store Connect — never hardcode dollar
 * amounts in UI; StoreKit supplies localized price strings.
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

/** The SKU list the mobile PlanPicker loads from StoreKit. */
export const APPLE_IAP_SKUS: readonly string[] = Object.keys(APPLE_IAP_PRODUCTS);

/**
 * Classify an Apple product id → plan/tier, or null when the id is not ours.
 * The server treats null as an UNCLASSIFIED product: dropped + alerted, never
 * guessed into a row (mirrors the Paddle `productKind==='unknown'` contract).
 */
export function classifyAppleProduct(
  productId: string | null | undefined,
): StoreProduct | null {
  if (!productId) return null;
  return APPLE_IAP_PRODUCTS[productId] ?? null;
}
