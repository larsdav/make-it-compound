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

export const PRICE_MONTHLY_USD = 12;

export const PRICE_ANNUAL_USD  = 99;

export const PRICE_ANNUAL_SAVINGS_PCT = Math.round(
  ((PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD) / (PRICE_MONTHLY_USD * 12)) * 100,
);

/** Absolute dollar savings of annual vs. 12× monthly. Drives the badge copy. */
export const PRICE_ANNUAL_SAVINGS_USD = PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD;

export const TRIAL_DAYS = 7;

/**
 * Coach (B2B) subscription tiers — display only. Single source of truth for
 * the three marketing surfaces that render the plan grid (home `/`,
 * `/pricing`, `/for-coaches`). Previously each page hard-coded its own copy
 * of this array, which drifted in casing + property names.
 *
 * IMPORTANT: these prices must match the Stripe products behind
 * STRIPE_COACH_STARTER_PRICE_ID / STRIPE_COACH_GROWTH_PRICE_ID /
 * STRIPE_COACH_PRO_PRICE_ID. Billing math always uses Stripe as the truth.
 */
export interface CoachTier {
  name:        string;
  priceUsd:    number;
  cap:         string;
  description: string;
  featured?:   boolean;
}

export const COACH_TIERS: CoachTier[] = [
  { name: "Starter", priceUsd: 49,  cap: "Up to 10 clients",  description: "Solo practitioners getting started." },
  { name: "Growth",  priceUsd: 99,  cap: "Up to 30 clients",  description: "A growing book of business.", featured: true },
  { name: "Pro",     priceUsd: 199, cap: "Unlimited clients", description: "Full practice with a team or large roster." },
];
