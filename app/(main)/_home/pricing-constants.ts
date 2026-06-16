/**
 * Single source of truth for marketing-site pricing display.
 *
 * IMPORTANT: when pricing is finalised before launch, update these constants
 * AND verify the corresponding products + price IDs match in the active
 * billing provider (BILLING_PROVIDER). The checkout flow resolves price refs
 * through getBillingProvider().resolvePriceRef — Paddle uses PADDLE_*_PRICE_ID,
 * Stripe uses STRIPE_*_PRICE_ID — those must be created in the provider's
 * dashboard with these dollar amounts.
 *
 * Display only — billing math always uses the active provider as the source of truth.
 */

export const PRICE_MONTHLY_USD = 12;

export const PRICE_ANNUAL_USD  = 120;

export const PRICE_ANNUAL_SAVINGS_PCT = Math.round(
  ((PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD) / (PRICE_MONTHLY_USD * 12)) * 100,
);

/** Absolute dollar savings of annual vs. 12× monthly. Drives the badge copy. */
export const PRICE_ANNUAL_SAVINGS_USD = PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD;

// Re-exported from the canonical definition so marketing copy can never
// drift from the trial the auth callback actually provisions.
export { TRIAL_DAYS } from "@/schemas/domain/subscription";

/**
 * Coach (B2B) subscription tiers for the marketing plan grid (home `/`,
 * `/pricing`, `/for-coaches`, and the coach onboarding plan picker).
 *
 * Derived from the canonical `COACH_PLANS` in `lib/coach/plans.ts` — that is
 * the single source of truth shared with server billing + limit enforcement.
 * Do NOT edit prices/caps here; edit them in `lib/coach/plans.ts`.
 */
export type { CoachPlan as CoachTier } from "@/lib/coach/plans";
export { COACH_PLANS as COACH_TIERS } from "@/lib/coach/plans";
