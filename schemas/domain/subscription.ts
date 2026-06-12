/**
 * Subscription domain schemas.
 *
 * Mirrors the public.subscriptions table. Used by:
 *   • Stripe webhook handler (validates the row before write)
 *   • Middleware (reads status to gate /app/*)
 *   • Settings UI (displays current plan + trial countdown)
 */

import { z } from "zod";
import { uuid, isoTimestamp } from "@/schemas/primitives";

// ── Enums (mirror the SQL types) ──────────────────────────────────────────────

export const subscriptionPlanSchema = z.enum([
  "legacy_free",
  "free_trial",
  "monthly",
  "annual",
]);

export const subscriptionStatusSchema = z.enum([
  "trialing",
  "active",
  "past_due",
  "cancelled",
  "paused",
]);

/** Statuses that grant access to /app/*. */
export const ACCESS_GRANTING_STATUSES = ["trialing", "active"] as const;
export type AccessGrantingStatus = typeof ACCESS_GRANTING_STATUSES[number];

export function canAccessApp(status: z.infer<typeof subscriptionStatusSchema>): boolean {
  return (ACCESS_GRANTING_STATUSES as readonly string[]).includes(status);
}

// ── Record ────────────────────────────────────────────────────────────────────

export const subscriptionSchema = z.object({
  id:                     uuid,
  user_id:                uuid,
  stripe_customer_id:     z.string().nullable(),
  stripe_subscription_id: z.string().nullable(),
  plan:                   subscriptionPlanSchema,
  status:                 subscriptionStatusSchema,
  trial_ends_at:          isoTimestamp.nullable(),
  current_period_ends_at: isoTimestamp.nullable(),
  cancelled_at:           isoTimestamp.nullable(),
  // Pending cancel-at-period-end (migration 0072). Stored as 0/1 in D1.
  cancel_at_period_end:   z.number().int().default(0),
  cancel_at:              isoTimestamp.nullable().optional(),
  created_at:             isoTimestamp,
  updated_at:             isoTimestamp,
});

export type SubscriptionRecord = z.infer<typeof subscriptionSchema>;

// ── Trial constants ───────────────────────────────────────────────────────────

export const TRIAL_DAYS                = 7;
export const TRIAL_REMINDER_DAYS_BEFORE = 3;

// ── Middleware gate ──────────────────────────────────────────────────────────
// Pure functions kept in the schemas layer so middleware can import them
// without dragging in @supabase/supabase-js at the edge.

export type GateDecision =
  | { allow: true }
  | {
      allow: false;
      redirectTo: "/pricing" | "/app/settings/billing" | "/app/household-coverage-ended" | "/app/reactivate";
      reason: string;
    };

/**
 * Map a subscription row to a routing decision.
 *
 * Consumer subscription rules:
 *   trialing | active  → allow
 *   past_due           → redirect to /app/settings/billing
 *   cancelled | paused → redirect to /pricing
 *   no row             → redirect to /pricing (the auth callback bootstraps a
 *                        trial; missing rows are a system error not the
 *                        user's fault — same redirect is fine)
 *
 * Coach bundling:
 *   An active or trialing coach_subscriptions row for the same user
 *   grants app access regardless of the consumer subscription's state.
 *   Coaches paying for the practice-management platform get Compound
 *   itself included — they're the practitioner using the app to
 *   coordinate with their clients. The coach sub's trial expiry is
 *   honored the same way as the consumer trial.
 *
 * Household bundling:
 *   The household OWNER's subscription covers every member. An active or
 *   trialing owner sub grants a member app access regardless of the
 *   member's own consumer row (same OR semantics as coach bundling). When
 *   the owner cancels/lapses, a member with no valid sub of their own loses
 *   access and is redirected to /app/household-coverage-ended (rather than
 *   /pricing) so the messaging reflects that it was the household sub that
 *   ended. `isHouseholdMember` is supplied by the caller (middleware) only
 *   for non-owner household members; owners are gated by their own sub.
 */
export function gateForApp(
  subscription: {
    status:                 z.infer<typeof subscriptionStatusSchema>;
    trial_ends_at?:         string | null;
    current_period_ends_at?: string | null;
  } | null,
  options: {
    coachSubscription?: {
      status:         "trialing" | "active" | "past_due" | "cancelled" | "paused";
      trial_ends_at?: string | null;
    } | null;
    householdOwnerSubscription?: {
      status:         "trialing" | "active" | "past_due" | "cancelled" | "paused";
      trial_ends_at?: string | null;
    } | null;
    isHouseholdMember?: boolean;
    now?: Date;
  } = {},
): GateDecision {
  const now = options.now ?? new Date();

  // Coach bundling takes precedence — if the user is on a paid or
  // trialing coach plan we never block their app access, even if the
  // consumer billing row is missing/cancelled/past_due.
  const coachSub = options.coachSubscription;
  if (coachSub && (coachSub.status === "active" || coachSub.status === "trialing")) {
    const coachTrialExpired =
      coachSub.status === "trialing"
      && coachSub.trial_ends_at
      && new Date(coachSub.trial_ends_at).getTime() < now.getTime();
    if (!coachTrialExpired) {
      return { allow: true };
    }
    // Coach trial expired — fall through to consumer-sub evaluation so
    // the user still gets app access if they're on a paid consumer plan.
  }

  // Household-owner bundling — a member rides on the owner's subscription.
  // Mirrors the coach block exactly: an active/trialing (non-expired) owner
  // sub grants access; otherwise fall through to the member's own sub.
  const ownerSub = options.householdOwnerSubscription;
  if (ownerSub && (ownerSub.status === "active" || ownerSub.status === "trialing")) {
    const ownerTrialExpired =
      ownerSub.status === "trialing"
      && ownerSub.trial_ends_at
      && new Date(ownerSub.trial_ends_at).getTime() < now.getTime();
    if (!ownerTrialExpired) {
      return { allow: true };
    }
  }

  // From here the decision is driven by the member's own subscription. If
  // it denies access and the caller is a household member, the owner's sub
  // must have lapsed (handled above) — send them to the coverage-ended page
  // instead of the generic /pricing or billing destinations.
  const deny = (
    redirectTo: "/pricing" | "/app/settings/billing" | "/app/reactivate",
    reason: string,
  ): GateDecision =>
    options.isHouseholdMember
      ? { allow: false, redirectTo: "/app/household-coverage-ended", reason: "household_coverage_lapsed" }
      : { allow: false, redirectTo, reason };

  if (!subscription) {
    return deny("/pricing", "no_subscription");
  }
  if (canAccessApp(subscription.status)) {
    // Bootstrapped trials live entirely in D1 (no Stripe subscription = no
    // webhook to flip status when the date passes). Enforce expiry here so
    // a non-upgrading user can't stay in `trialing` indefinitely. The daily
    // trial-emails cron also flips the row to `cancelled` for consistency,
    // but the gate check is the authoritative cut-off.
    if (
      subscription.status === "trialing"
      && subscription.trial_ends_at
      && new Date(subscription.trial_ends_at).getTime() < now.getTime()
    ) {
      // Trial expired users have an existing account — send them to billing
      // where they can subscribe directly, not to /pricing where the CTAs
      // go to /signup and leave them stuck in a redirect loop.
      return deny("/app/settings/billing", "trial_expired");
    }
    return { allow: true };
  }
  if (subscription.status === "past_due") {
    return deny("/app/settings/billing", "past_due");
  }
  // Cancelled-but-still-within-paid-period: Stripe marks the subscription
  // `canceled` immediately when cancel_at_period_end fires the deletion event,
  // but the user has already paid through current_period_ends_at. Grant access
  // until that date passes, then fall through to the billing redirect.
  if (subscription.status === "cancelled") {
    if (
      subscription.current_period_ends_at &&
      new Date(subscription.current_period_ends_at).getTime() > now.getTime()
    ) {
      return { allow: true };
    }
    // Cancelled users have an existing account — sending them to /pricing
    // forces them to re-discover their login and figure out how to come back.
    // /app/reactivate is the dedicated post-cancellation state: it explains
    // that their setup is saved (12-month restore window) and links into the
    // billing page's checkout to resubscribe.
    return deny("/app/reactivate", "cancelled");
  }
  return deny("/pricing", subscription.status);
}

/** Paths that remain reachable even when gateForApp would otherwise block. */
const ALWAYS_ALLOWED_PREFIXES = [
  "/app/settings/billing",
  "/app/onboarding",
  // A gated household member is redirected here — it must remain reachable
  // while gated or the redirect would loop.
  "/app/household-coverage-ended",
  // Post-cancellation landing — same loop-avoidance requirement.
  "/app/reactivate",
] as const;

export function isPathAlwaysAllowed(pathname: string): boolean {
  return ALWAYS_ALLOWED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
