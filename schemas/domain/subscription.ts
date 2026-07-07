/**
 * Subscription domain schemas.
 *
 * Mirrors the public.subscriptions table. Used by:
 *   • Paddle webhook handler (validates the row before write)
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

/** Feature tier — orthogonal to `plan` (billing cycle). 'plus' = Compound Plus
 *  upper tier (migration 0107). NOT part of the app-access gate. */
export const subscriptionTierSchema = z.enum(["base", "plus"]);
export type SubscriptionTier = z.infer<typeof subscriptionTierSchema>;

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
  billing_customer_ref:     z.string().nullable(),
  billing_subscription_ref: z.string().nullable(),
  plan:                   subscriptionPlanSchema,
  // Default 'base' so a row read before migration 0107 (or any caller that
  // doesn't select the column) parses safely instead of throwing.
  plan_tier:              subscriptionTierSchema.default("base"),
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

// 14 days, CARD-FREE and tracked locally (restored 2026-07-07; the trial was
// card-required + Paddle-managed 2026-06-24→2026-07-07, 34 days before that,
// 7 before 2026-06-12). ensureUserBootstrap → ensureSubscription
// (lib/subscription.ts) creates the local row on first login/boot: plan
// 'free_trial', status 'trialing', no billing refs. Paddle Prices carry NO
// trial — the first checkout charges immediately and its webhook overwrites
// the local row. Length is still a COST lever (every trial day bills Plaid
// ~$0.30+/connected account for users who may never pay), and with no card on
// file conversion is an ACTIVE choice — the trial-email cadence
// (src/workers/cron/trial-emails.ts) + the gateForApp expiry cut-off are the
// conversion funnel. Emails are END-anchored (N days before trial_ends_at),
// so they track this value automatically — no email-timing change needed.
export const TRIAL_DAYS                = 14;
export const TRIAL_REMINDER_DAYS_BEFORE = 3;

// ── Middleware gate ──────────────────────────────────────────────────────────
// Pure functions kept in the schemas layer so middleware can import them
// without dragging in @supabase/supabase-js at the edge.

export type GateDecision =
  | { allow: true }
  | {
      allow: false;
      redirectTo: "/pricing" | "/app/settings/billing" | "/app/household-coverage-ended" | "/app/sponsorship-ended" | "/app/reactivate";
      reason: string;
    };

// ── Coach sponsorship (sponsored seats, migration 0100) ─────────────────────
// Pure helpers kept here (not lib/coach/sponsorship.ts) so middleware can
// import them at the edge without dragging in the billing SDK.

/** Days a client keeps app access after a sponsorship ends. */
export const SPONSORSHIP_GRACE_DAYS = 14;

/**
 * Whether a sponsorship row currently covers its client.
 *
 *   active                                  → covered (a dead coach sub is a
 *     transient state — the Paddle webhook lapses rows promptly, and the
 *     grace window applies from that moment)
 *   revoked/lapsed within the grace window  → covered
 */
export function sponsorshipCovers(
  row: { status: string; ended_at: string | null },
  now: Date = new Date(),
): boolean {
  if (row.status === "active") return true;
  if (!row.ended_at) return false;
  return new Date(row.ended_at).getTime() + SPONSORSHIP_GRACE_DAYS * 86_400_000 > now.getTime();
}

/**
 * Map a subscription row to a routing decision.
 *
 * Consumer subscription rules:
 *   trialing | active  → allow
 *   past_due           → redirect to /app/settings/billing
 *   cancelled | paused → redirect to /pricing
 *   no row             → redirect to /app/settings/billing (transient/legacy:
 *                        ensureUserBootstrap creates the local free trial on
 *                        first login, so a missing row means bootstrap hasn't
 *                        run yet for this account or its insert failed —
 *                        billing offers checkout either way)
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
    /**
     * Coach-sponsored seat coverage (sponsored_seats, migration 0100).
     * `sponsorCovered` = an active (or in-grace) sponsorship covers this
     * user right now → allow, regardless of their own consumer row.
     * `isSponsoredClient` = the user has a sponsorship history; when their
     * own sub also denies, route them to /app/sponsorship-ended so the
     * messaging reflects that it was the coach's seat that ended.
     */
    sponsorCovered?:    boolean;
    isSponsoredClient?: boolean;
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

  // Coach-sponsored seat — a covered client passes regardless of their own
  // consumer row (same OR semantics as the coach + household bundles).
  if (options.sponsorCovered) {
    return { allow: true };
  }

  // From here the decision is driven by the member's own subscription. If
  // it denies access and the caller is a household member, the owner's sub
  // must have lapsed (handled above) — send them to the coverage-ended page
  // instead of the generic /pricing or billing destinations. Same for a
  // previously-sponsored client whose seat ended (past grace).
  const deny = (
    redirectTo: "/pricing" | "/app/settings/billing" | "/app/reactivate",
    reason: string,
  ): GateDecision =>
    options.isHouseholdMember
      ? { allow: false, redirectTo: "/app/household-coverage-ended", reason: "household_coverage_lapsed" }
      : options.isSponsoredClient
        ? { allow: false, redirectTo: "/app/sponsorship-ended", reason: "sponsorship_lapsed" }
        : { allow: false, redirectTo, reason };

  if (!subscription) {
    // A missing subscriptions row should be TRANSIENT: ensureUserBootstrap
    // creates the local card-free trial on first login/boot (restored
    // 2026-07-07). Reaching here means bootstrap hasn't run yet for this
    // account or its insert failed — send them to billing (which offers
    // checkout), NOT /pricing, whose CTAs target /signup and would loop an
    // already-authenticated user. The next login/boot retries the bootstrap.
    return deny("/app/settings/billing", "no_subscription");
  }
  if (canAccessApp(subscription.status)) {
    // Bootstrapped trials live entirely in D1 (no Paddle subscription = no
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
  // Cancelled-but-still-within-paid-period: Paddle marks the subscription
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
  // NOTE: /app/onboarding is deliberately NOT here (2026-06-24, kept under
  // the card-free local trial): a GATED user (expired trial, missing row)
  // must be routed to billing even from the onboarding route — the middleware
  // sub-gate runs on /app/onboarding too. A brand-new user passes the gate
  // (bootstrap creates their trialing row before the first portal render),
  // so this never affects the normal signup → onboarding flow.
  // A gated household member is redirected here — it must remain reachable
  // while gated or the redirect would loop.
  "/app/household-coverage-ended",
  // A gated previously-sponsored client is redirected here — same
  // loop-avoidance requirement.
  "/app/sponsorship-ended",
  // Post-cancellation landing — same loop-avoidance requirement.
  "/app/reactivate",
] as const;

export function isPathAlwaysAllowed(pathname: string): boolean {
  return ALWAYS_ALLOWED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
