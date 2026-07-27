/**
 * Subscription / billing types — derived from lib/subscription.ts plans and
 * the GET /api/mobile/boot `subscription` object. Coach tiers mirror the
 * three Paddle coach price IDs (lib/coach/plans.ts).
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
  /**
   * Who bills the row (migration 0149; additive-optional — older app builds
   * and pre-0149 servers omit it, treat absent as "paddle"). 'apple' →
   * subscription is managed in the App Store, never on the web.
   */
  billingProvider?:    "paddle" | "apple" | "google";
}
