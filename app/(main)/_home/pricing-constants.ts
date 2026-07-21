/**
 * Single source of truth for marketing-site pricing display.
 *
 * IMPORTANT: when pricing is finalised before launch, update these constants
 * AND verify the corresponding products + price IDs match in the active
 * billing provider (Paddle). The checkout flow resolves price refs through
 * getBillingProvider().resolvePriceRef — Paddle uses PADDLE_*_PRICE_ID — those
 * must be created in the Paddle dashboard with these dollar amounts.
 *
 * Display only — billing math always uses the active provider as the source of truth.
 */

/** Percent saved by paying annual vs. 12× monthly, for a given pair. */
const annualSavingsPct = (monthly: number, annual: number) =>
  Math.round(((monthly * 12 - annual) / (monthly * 12)) * 100);

// ── Base plan (the entry tier — everything except the Plus-only surfaces) ──
export const PRICE_MONTHLY_USD = 9.99;

export const PRICE_ANNUAL_USD  = 99;

export const PRICE_ANNUAL_SAVINGS_PCT = annualSavingsPct(PRICE_MONTHLY_USD, PRICE_ANNUAL_USD);

/** Absolute dollar savings of annual vs. 12× monthly. Drives the badge copy. */
export const PRICE_ANNUAL_SAVINGS_USD = Math.round(PRICE_MONTHLY_USD * 12 - PRICE_ANNUAL_USD);

// ── Plus plan (upper tier — adds Ask AI, investing projections, precision
//    bank-powered bill tracking, automatic home valuation, tax export, the
//    HSA vault + FIRE plan (2026-07-21);
//    gated server-side by `plan_tier='plus'`, see lib/billing/tier.ts).
//    These display amounts MUST match the Paddle products behind
//    PADDLE_PLUS_MONTHLY_PRICE_ID / PADDLE_PLUS_ANNUAL_PRICE_ID. ──
export const PRICE_PLUS_MONTHLY_USD = 16.99;

export const PRICE_PLUS_ANNUAL_USD  = 169;

export const PRICE_PLUS_ANNUAL_SAVINGS_PCT = annualSavingsPct(
  PRICE_PLUS_MONTHLY_USD,
  PRICE_PLUS_ANNUAL_USD,
);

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
