/**
 * Compound for Coaches billing.
 *
 * Three Stripe products map to internal plans:
 *
 *   starter  $79/mo   10 clients      STRIPE_COACH_STARTER_PRICE_ID
 *   growth   $159/mo  30 clients      STRIPE_COACH_GROWTH_PRICE_ID
 *   pro      $299/mo  unlimited       STRIPE_COACH_PRO_PRICE_ID
 *
 * The Stripe webhook handler in app/api/webhooks/stripe upserts
 * coach_subscriptions rows whenever a coach's subscription changes. Reads
 * here are convenience wrappers used by /coach/* layouts and middleware
 * to gate access on active subscription status.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider } from "@/lib/billing";
import { clientLimitForPlan } from "@/lib/coach/limits";
import { COACH_PLAN_BY_KEY, coachPriceIdForPlan, coachPlanForPriceId } from "@/lib/coach/plans";
import type { CoachSubscriptionPlan, SubscriptionStatus } from "@/lib/types/db";

/**
 * Free-trial length for coach plans, in days.
 *
 * Sized so a coach's value has time to materialise: they invite clients,
 * those clients sign up, connect a bank via Plaid, and accumulate enough
 * transaction history for the dashboard/insights to populate — realistically
 * 2–4 weeks. (The consumer trial is `TRIAL_DAYS` = 34 for the same
 * see-a-full-month-cycle reason.)
 */
export const COACH_TRIAL_DAYS = 30;

/** Keyed plan display data. Derived from the canonical `COACH_PLANS`. */
export const COACH_PLAN_DISPLAY: Record<CoachSubscriptionPlan, { name: string; priceUsd: number; clients: string }> =
  COACH_PLAN_BY_KEY;

// Stripe price-id ↔ plan mapping lives in lib/coach/plans.ts (dep-free, no
// import cycle with lib/stripe.ts). Re-exported here for back-compat with
// existing callers/tests that import them from this module.
export { coachPriceIdForPlan, coachPlanForPriceId };

export interface CoachSubscriptionState {
  hasActive:           boolean;
  status:              SubscriptionStatus | null;
  plan:                CoachSubscriptionPlan | null;
  clientLimit:         number;
  currentPeriodEndsAt: string | null;
  trialEndsAt:         string | null;
}

export async function getCoachSubscriptionState(coachId: string): Promise<CoachSubscriptionState> {
  const env = await getEnvAsync();
  const data = await env.DB_CORE
    .prepare(
      "SELECT plan, status, client_limit, current_period_ends_at, trial_ends_at " +
      "FROM coach_subscriptions WHERE coach_id = ? LIMIT 1",
    )
    .bind(coachId)
    .first<{
      plan: CoachSubscriptionPlan;
      status: SubscriptionStatus;
      client_limit: number;
      current_period_ends_at: string | null;
      trial_ends_at: string | null;
    }>();

  if (!data) {
    return { hasActive: false, status: null, plan: null, clientLimit: 0, currentPeriodEndsAt: null, trialEndsAt: null };
  }

  const trialLive = !data.trial_ends_at || new Date(data.trial_ends_at) > new Date();

  return {
    hasActive: data.status === "active" || (data.status === "trialing" && trialLive),
    status: data.status,
    plan: data.plan,
    clientLimit: data.client_limit,
    currentPeriodEndsAt: data.current_period_ends_at,
    trialEndsAt: data.trial_ends_at,
  };
}

/**
 * Create a Stripe Checkout Session for a coach selecting a plan post-approval.
 * Returns the redirect URL the client should follow.
 */
export async function createCoachCheckoutSession(input: {
  coachId:    string;
  coachEmail: string;
  plan:       CoachSubscriptionPlan;
  successUrl: string;
  cancelUrl:  string;
}): Promise<{ url: string | null; error?: string }> {
  const provider = getBillingProvider();

  const priceId = provider.resolvePriceRef({ kind: "coach", plan: input.plan });
  if (!priceId) return { url: null, error: `Missing price id for coach plan "${input.plan}"` };

  // Reuse an existing customer if we have one for this coach.
  const env = await getEnvAsync();
  const existingSub = await env.DB_CORE
    .prepare("SELECT stripe_customer_id FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(input.coachId)
    .first<{ stripe_customer_id: string | null }>();

  const { customerRef, created } = await provider.ensureCustomer({
    kind:                "coach",
    email:               input.coachEmail,
    metadata:            { coach_id: input.coachId, subscription_kind: "coach" },
    existingCustomerRef: existingSub?.stripe_customer_id ?? null,
  });
  // A freshly-created customer when a row already existed means the stored id
  // was stale — rebind it so the webhook can correlate on the first event.
  if (created && existingSub) {
    await env.DB_CORE
      .prepare("UPDATE coach_subscriptions SET stripe_customer_id = ? WHERE coach_id = ?")
      .bind(customerRef, input.coachId)
      .run();
  }

  const { url } = await provider.createCheckout({
    kind:        "coach",
    priceRef:    priceId,
    customerRef,
    successUrl:  input.successUrl,
    cancelUrl:   input.cancelUrl,
    // Don't force a card up front — the marketing promises "no credit card
    // required" for the trial. The processor collects payment details only when
    // the trial converts. Pairs with `grantTrialDays` below.
    collectPaymentMethodIfRequired: true,
    // Only grant the 30-day trial on a coach's first Checkout. If a
    // coach_subscriptions row already exists they've had their trial — no
    // second trial on re-subscribe.
    ...(!existingSub ? { grantTrialDays: COACH_TRIAL_DAYS } : {}),
    allowPromotionCodes: true,
    metadata: { coach_id: input.coachId, subscription_kind: "coach", plan: input.plan },
  });

  return { url };
}

/** Create a Stripe Customer Portal session for the coach to manage billing. */
export async function createCoachPortalSession(input: {
  coachId:   string;
  returnUrl: string;
}): Promise<{ url: string | null; error?: string }> {
  const env = await getEnvAsync();
  const data = await env.DB_CORE
    .prepare("SELECT stripe_customer_id FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(input.coachId)
    .first<{ stripe_customer_id: string | null }>();
  if (!data?.stripe_customer_id) return { url: null, error: "No Stripe customer for this coach" };

  const provider = getBillingProvider();
  const result = await provider.createPortalSession({
    customerRef: data.stripe_customer_id,
    returnUrl:   input.returnUrl,
  });
  if ("error" in result) {
    return { url: null, error: "Stripe customer no longer exists — please choose a plan to start a new subscription." };
  }
  return { url: result.url };
}

/** Client-limit-for-plan re-export so callers don't need two imports. */
export { clientLimitForPlan };
