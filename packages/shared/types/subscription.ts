/**
 * Subscription / billing types — derived from lib/subscription.ts plans and
 * the GET /api/mobile/boot `subscription` object. Coach tiers mirror the
 * three Stripe coach price IDs (lib/coach/plans.ts).
 */

/** Consumer plan, as serialized by GET /api/mobile/boot. */
export type ConsumerPlan = "free_trial" | "monthly" | "annual" | "legacy_free";

/** Subscription lifecycle status (note: British spelling `cancelled`,
 *  matching the server). */
export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "paused";

/** Compound for Coaches B2B tier. */
export type CoachPlanTier = "starter" | "growth" | "pro";

/** `subscription` object inside GET /api/mobile/boot. */
export interface BootSubscription {
  plan:                ConsumerPlan;
  status:              SubscriptionStatus;
  trialEndsAt:         string | null;
  currentPeriodEndsAt: string | null;
}
