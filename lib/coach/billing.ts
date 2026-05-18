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

import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/stripe";
import { clientLimitForPlan } from "@/lib/coach/limits";
import type { CoachSubscriptionPlan, SubscriptionStatus } from "@/supabase/types";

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
  hasActive:     boolean;
  status:        SubscriptionStatus | null;
  plan:          CoachSubscriptionPlan | null;
  clientLimit:   number;
  currentPeriodEndsAt: string | null;
}

export async function getCoachSubscriptionState(coachId: string): Promise<CoachSubscriptionState> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("coach_subscriptions")
    .select("plan, status, client_limit, current_period_ends_at")
    .eq("coach_id", coachId)
    .maybeSingle();

  if (!data) {
    return { hasActive: false, status: null, plan: null, clientLimit: 0, currentPeriodEndsAt: null };
  }

  return {
    hasActive:           data.status === "active" || data.status === "trialing",
    status:              data.status,
    plan:                data.plan,
    clientLimit:         data.client_limit,
    currentPeriodEndsAt: data.current_period_ends_at,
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
  const admin = createAdminClient();
  const { data: existingSub } = await admin
    .from("coach_subscriptions")
    .select("stripe_customer_id")
    .eq("coach_id", input.coachId)
    .maybeSingle();

  let customerId = existingSub?.stripe_customer_id ?? undefined;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: input.coachEmail,
      metadata: { coach_id: input.coachId, subscription_kind: "coach" },
    });
    customerId = customer.id;
  }

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: input.successUrl,
    cancel_url:  input.cancelUrl,
    subscription_data: {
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
  const admin = createAdminClient();
  const { data } = await admin
    .from("coach_subscriptions")
    .select("stripe_customer_id")
    .eq("coach_id", input.coachId)
    .maybeSingle();
  if (!data?.stripe_customer_id) return { url: null, error: "No Stripe customer for this coach" };

  const stripe = getStripe();
  const session = await stripe.billingPortal.sessions.create({
    customer: data.stripe_customer_id,
    return_url: input.returnUrl,
  });
  return { url: session.url };
}

/** Client-limit-for-plan re-export so callers don't need two imports. */
export { clientLimitForPlan };
