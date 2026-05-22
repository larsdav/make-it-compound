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
  created_at:             isoTimestamp,
  updated_at:             isoTimestamp,
});

export type SubscriptionRecord = z.infer<typeof subscriptionSchema>;

// ── Trial constants ───────────────────────────────────────────────────────────

export const TRIAL_DAYS                = 14;
export const TRIAL_REMINDER_DAYS_BEFORE = 3;

// ── Middleware gate ──────────────────────────────────────────────────────────
// Pure functions kept in the schemas layer so middleware can import them
// without dragging in @supabase/supabase-js at the edge.

export type GateDecision =
  | { allow: true }
  | { allow: false; redirectTo: "/pricing" | "/app/settings/billing"; reason: string };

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
 */
export function gateForApp(
  subscription: {
    status:         z.infer<typeof subscriptionStatusSchema>;
    trial_ends_at?: string | null;
  } | null,
  options: {
    coachSubscription?: {
      status:         "trialing" | "active" | "past_due" | "cancelled" | "paused";
      trial_ends_at?: string | null;
    } | null;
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

  if (!subscription) {
    return { allow: false, redirectTo: "/pricing", reason: "no_subscription" };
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
      return { allow: false, redirectTo: "/pricing", reason: "trial_expired" };
    }
    return { allow: true };
  }
  if (subscription.status === "past_due") {
    return { allow: false, redirectTo: "/app/settings/billing", reason: "past_due" };
  }
  // Cancelled users have an existing account — sending them to /pricing
  // forces them to re-discover their login and figure out how to come back.
  // /app/settings/billing renders a "Welcome back" reactivation card instead.
  if (subscription.status === "cancelled") {
    return { allow: false, redirectTo: "/app/settings/billing", reason: "cancelled" };
  }
  return { allow: false, redirectTo: "/pricing", reason: subscription.status };
}

/** Paths that remain reachable even when gateForApp would otherwise block. */
const ALWAYS_ALLOWED_PREFIXES = [
  "/app/settings/billing",
  "/app/onboarding",
] as const;

export function isPathAlwaysAllowed(pathname: string): boolean {
  return ALWAYS_ALLOWED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
