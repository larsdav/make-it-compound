/**
 * Single source of truth for marketing-site pricing display.
 *
 * IMPORTANT: when pricing is finalised before launch, update these constants
 * AND verify the corresponding Stripe products + price IDs match. The
 * checkout flow uses STRIPE_MONTHLY_PRICE_ID / STRIPE_ANNUAL_PRICE_ID env
 * vars — those must be created in the Stripe Dashboard with these dollar
 * amounts.
 *
 * Display only — billing math always uses Stripe as the source of truth.
 */

// [PLACEHOLDER: finalize price] — $10–15/month range; $12 used until decided
export const PRICE_MONTHLY_USD = 12;

// [PLACEHOLDER: finalize price] — $99/year, ≈ 30% off the monthly equivalent
export const PRICE_ANNUAL_USD  = 99;

export const PRICE_ANNUAL_SAVINGS_PCT = Math.round(
  ((PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD) / (PRICE_MONTHLY_USD * 12)) * 100,
);

/** Absolute dollar savings of annual vs. 12× monthly. Drives the badge copy. */
export const PRICE_ANNUAL_SAVINGS_USD = PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD;

export const TRIAL_DAYS = 14;
