/**
 * Compound for Coaches billing.
 *
 * Three Stripe products map to internal plans:
 *
 *   starter  $49/mo   10 clients      STRIPE_COACH_STARTER_PRICE_ID
 *   growth   $99/mo   30 clients      STRIPE_COACH_GROWTH_PRICE_ID
 *   pro      $199/mo  unlimited       STRIPE_COACH_PRO_PRICE_ID
 *
 * The Stripe webhook handler in app/api/webhooks/stripe upserts
 * coach_subscriptions rows whenever a coach's subscription changes. Reads
 * here are convenience wrappers used by /coach/* layouts and middleware
 * to gate access on active subscription status.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { clientLimitForPlan } from "@/lib/coach/limits";
import type { CoachSubscriptionPlan, SubscriptionStatus } from "@/lib/types/db";

/**
 * Free-trial length for coach plans, in days.
 *
 * Longer than the consumer trial (`TRIAL_DAYS` = 7) on purpose: a coach's
 * value only materialises after they invite clients, those clients sign up,
 * connect a bank via Plaid, and accumulate enough transaction history for the
 * dashboard/insights to populate — realistically 2–4 weeks. A 7-day coach
 * trial routinely expired before the coach ever saw a populated dashboard.
 */
export const COACH_TRIAL_DAYS = 30;

export const COACH_PLAN_DISPLAY: Record<CoachSubscriptionPlan, { name: string; priceUsd: number; clients: string }> = {
  starter: { name: "Starter", priceUsd: 49,  clients: "up to 10 clients" },
  growth:  { name: "Growth",  priceUsd: 99,  clients: "up to 30 clients" },
  pro:     { name: "Pro",     priceUsd: 199, clients: "unlimited clients" },
};

export function coachPriceIdForPlan(plan: CoachSubscriptionPlan): string | null {
  switch (plan) {
    case "starter": return process.env.STRIPE_COACH_STARTER_PRICE_ID ?? null;
    case "growth":  return process.env.STRIPE_COACH_GROWTH_PRICE_ID  ?? null;
    case "pro":     return process.env.STRIPE_COACH_PRO_PRICE_ID     ?? null;
  }
}

/** Reverse lookup. Returns null when the price id isn't a coach plan. */
export function coachPlanForPriceId(priceId: string | null | undefined): CoachSubscriptionPlan | null {
  if (!priceId) return null;
  if (priceId === process.env.STRIPE_COACH_STARTER_PRICE_ID) return "starter";
  if (priceId === process.env.STRIPE_COACH_GROWTH_PRICE_ID)  return "growth";
  if (priceId === process.env.STRIPE_COACH_PRO_PRICE_ID)     return "pro";
  return null;
}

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
  const priceId = coachPriceIdForPlan(input.plan);
  if (!priceId) return { url: null, error: `Missing STRIPE_COACH_${input.plan.toUpperCase()}_PRICE_ID` };

  const stripe = getStripe();

  // Reuse an existing Stripe customer if we have one for this coach.
  const env = await getEnvAsync();
  const existingSub = await env.DB_CORE
    .prepare("SELECT stripe_customer_id FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(input.coachId)
    .first<{ stripe_customer_id: string | null }>();

  let customerId = existingSub?.stripe_customer_id ?? undefined;
  if (customerId) {
    try {
      const existing = await stripe.customers.retrieve(customerId);
      if ((existing as { deleted?: boolean }).deleted) customerId = undefined;
    } catch (err) {
      const code = (err as { code?: string; statusCode?: number })?.code;
      const status = (err as { statusCode?: number })?.statusCode;
      if (code === "resource_missing" || status === 404) {
        customerId = undefined;
      } else {
        throw err;
      }
    }
  }
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: input.coachEmail,
      metadata: { coach_id: input.coachId, subscription_kind: "coach" },
    });
    customerId = customer.id;
    // Clear the stale id so the webhook can rebind to the new customer on first event.
    if (existingSub) {
      await env.DB_CORE
        .prepare("UPDATE coach_subscriptions SET stripe_customer_id = ? WHERE coach_id = ?")
        .bind(customerId, input.coachId)
        .run();
    }
  }

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: input.successUrl,
    cancel_url:  input.cancelUrl,
    // Don't force a card up front — the marketing promises "no credit card
    // required" for the trial. Stripe collects payment details only when the
    // trial converts. Pairs with `trial_period_days` below.
    payment_method_collection: "if_required",
    subscription_data: {
      // Only grant the 30-day trial on a coach's first Checkout. If a
      // coach_subscriptions row already exists they've had their trial
      // (active, cancelled, or otherwise) — no second trial on re-subscribe.
      ...(!existingSub ? { trial_period_days: COACH_TRIAL_DAYS } : {}),
      metadata: { coach_id: input.coachId, subscription_kind: "coach", plan: input.plan },
    },
    metadata: { coach_id: input.coachId, subscription_kind: "coach", plan: input.plan },
    allow_promotion_codes: true,
  });

  return { url: session.url };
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

  const stripe = getStripe();
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: data.stripe_customer_id,
      return_url: input.returnUrl,
    });
    return { url: session.url };
  } catch (err) {
    const code = (err as { code?: string; statusCode?: number })?.code;
    const status = (err as { statusCode?: number })?.statusCode;
    if (code === "resource_missing" || status === 404) {
      return { url: null, error: "Stripe customer no longer exists — please choose a plan to start a new subscription." };
    }
    throw err;
  }
}

/** Client-limit-for-plan re-export so callers don't need two imports. */
export { clientLimitForPlan };
