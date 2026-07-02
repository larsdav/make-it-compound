/**
 * Compound for Coaches billing.
 *
 * Three Paddle products map to internal plans:
 *
 *   starter  $79/mo   10 clients      PADDLE_COACH_STARTER_PRICE_ID
 *   growth   $159/mo  30 clients      PADDLE_COACH_GROWTH_PRICE_ID
 *   pro      $299/mo  unlimited       PADDLE_COACH_PRO_PRICE_ID
 *
 * The billing webhook handler in app/api/webhooks/paddle upserts
 * coach_subscriptions rows whenever a coach's subscription changes. Reads
 * here are convenience wrappers used by /coach/* layouts and middleware
 * to gate access on active subscription status.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider } from "@/lib/billing";
import { clientLimitForPlan } from "@/lib/coach/limits";
import { COACH_PLAN_BY_KEY, coachPriceIdForPlan, coachPlanForPriceId } from "@/lib/coach/plans";
import { logger } from "@/lib/log";
import type { CoachSubscriptionPlan, SubscriptionStatus } from "@/lib/types/db";

const log = logger.child({ module: "coach.billing" });

/**
 * Free-trial length for coach plans, in days.
 *
 * Sized so a coach's value has time to materialise: they invite clients,
 * those clients sign up, connect a bank via Plaid, and accumulate enough
 * transaction history for the dashboard/insights to populate — realistically
 * 2–4 weeks. (The consumer trial is shorter — `TRIAL_DAYS` = 14, 2026-06-24 —
 * because it's headed card-required + auto-convert, where trial length is a
 * cost lever; a coach needs the longer window to evaluate the client roster.)
 */
export const COACH_TRIAL_DAYS = 34;

/** Keyed plan display data. Derived from the canonical `COACH_PLANS`. */
export const COACH_PLAN_DISPLAY: Record<CoachSubscriptionPlan, { name: string; priceUsd: number; clients: string }> =
  COACH_PLAN_BY_KEY;

// Paddle price-id ↔ plan mapping lives in lib/coach/plans.ts (dep-free).
// Re-exported here for back-compat with existing callers/tests that import
// them from this module.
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
 * Create a billing-provider checkout session for a coach selecting a plan
 * post-approval. Returns the redirect URL the client should follow.
 *
 * On failure, `error` is a STABLE slug the route maps to a status/user copy
 * (never internal detail): `"already_subscribed"` | `"billing_unconfigured"`.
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
  if (!priceId) {
    // Config problem (unset PADDLE_COACH_*_PRICE_ID). Log the specifics
    // server-side only and hand callers the stable `billing_unconfigured`
    // slug — the same code the consumer checkout route uses — so the internal
    // "missing price id" detail is never echoed to a client.
    log.error("coach_price_id_missing", { plan: input.plan });
    return { url: null, error: "billing_unconfigured" };
  }

  // Reuse an existing customer if we have one for this coach.
  const env = await getEnvAsync();
  const existingSub = await env.DB_CORE
    .prepare("SELECT billing_customer_ref, status, trial_ends_at FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(input.coachId)
    .first<{ billing_customer_ref: string | null; status: string | null; trial_ends_at: string | null }>();
  // A coach's first checkout has no coach_subscriptions row yet (it's only
  // created by the webhook), so also check PROFILES (always exists) — same
  // correlation-anchor pattern as the consumer flow (migration 0108). Without
  // this, a first-time checkout never persists the newly-created Paddle
  // customer ref anywhere, so a retry before the webhook lands re-POSTs
  // /customers with the same email and Paddle 409s `customer_already_exists`.
  const existingProfile = await env.DB_CORE
    .prepare("SELECT billing_customer_ref FROM profiles WHERE id = ? LIMIT 1")
    .bind(input.coachId)
    .first<{ billing_customer_ref: string | null }>();

  // Footgun guard: never run a fresh checkout for a coach who already has a LIVE
  // subscription. Checkout creates a NEW subscription, so a "switch plan" click
  // would double-bill — the old sub keeps charging while the DB tracks only the
  // new one (ON CONFLICT(coach_id) overwrites the row). Plan changes must go
  // through the billing portal (in-place swap + proration). Initial selection
  // (no live sub) proceeds as before.
  const subLive =
    existingSub?.status === "active" ||
    (existingSub?.status === "trialing" &&
      (!existingSub.trial_ends_at || new Date(existingSub.trial_ends_at) > new Date()));
  if (subLive) {
    return { url: null, error: "already_subscribed" };
  }

  const { customerRef, created } = await provider.ensureCustomer({
    kind:                "coach",
    email:               input.coachEmail,
    metadata:            { coach_id: input.coachId, subscription_kind: "coach" },
    existingCustomerRef: existingSub?.billing_customer_ref ?? existingProfile?.billing_customer_ref ?? null,
  });
  // Persist the ref on PROFILES unconditionally (correlation anchor that
  // always exists, mirrors the consumer flow) so a checkout retry before the
  // webhook lands reuses this customer instead of re-POSTing /customers.
  if (created || existingProfile?.billing_customer_ref !== customerRef) {
    await env.DB_CORE
      .prepare("UPDATE profiles SET billing_customer_ref = ? WHERE id = ?")
      .bind(customerRef, input.coachId)
      .run();
  }
  // A freshly-created customer when a coach_subscriptions row already existed
  // means the stored id there was stale — rebind it too so the webhook's
  // primary (coach_subscriptions) lookup stays correct.
  if (created && existingSub) {
    await env.DB_CORE
      .prepare("UPDATE coach_subscriptions SET billing_customer_ref = ? WHERE coach_id = ?")
      .bind(customerRef, input.coachId)
      .run();
  }

  const { url } = await provider.createCheckout({
    kind:        "coach",
    priceRef:    priceId,
    customerRef,
    successUrl:  input.successUrl,
    cancelUrl:   input.cancelUrl,
    // Paddle checkout always collects a card for a trialing subscription
    // (charge deferred until the trial ends), which is why the coach-facing
    // copy says "card required, no charge until it ends" rather than "no
    // credit card required". Pairs with `grantTrialDays`.
    collectPaymentMethodIfRequired: true,
    // Only grant the 34-day trial on a coach's first Checkout. If a
    // coach_subscriptions row already exists they've had their trial — no
    // second trial on re-subscribe.
    ...(!existingSub ? { grantTrialDays: COACH_TRIAL_DAYS } : {}),
    allowPromotionCodes: true,
    metadata: { coach_id: input.coachId, subscription_kind: "coach", plan: input.plan },
  });

  return { url };
}

/** Create a billing-provider customer portal session for the coach to manage billing. */
export async function createCoachPortalSession(input: {
  coachId:   string;
  returnUrl: string;
}): Promise<{ url: string | null; error?: string }> {
  const env = await getEnvAsync();
  const data = await env.DB_CORE
    .prepare("SELECT billing_customer_ref FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(input.coachId)
    .first<{ billing_customer_ref: string | null }>();
  if (!data?.billing_customer_ref) return { url: null, error: "No billing customer for this coach" };

  const provider = getBillingProvider();
  const result = await provider.createPortalSession({
    customerRef: data.billing_customer_ref,
    returnUrl:   input.returnUrl,
  });
  if ("error" in result) {
    return { url: null, error: "Billing customer no longer exists — please choose a plan to start a new subscription." };
  }
  return { url: result.url };
}

/**
 * Switch a coach's plan IN PLACE (upgrade/downgrade) on their existing
 * subscription. Paddle's customer portal can't self-serve plan switches, so we
 * drive the change through the provider API. The resulting `subscription.updated`
 * webhook is what writes the new plan + client_limit (and re-syncs seat
 * overage) — this never writes the row itself. Returns a stable error rather
 * than throwing so the route can map it to a status/copy.
 */
export async function changeCoachPlan(
  coachId: string,
  plan: CoachSubscriptionPlan,
): Promise<
  | { ok: true }
  | { ok: false; error: "no_active_subscription" | "same_plan" | "price_missing" }
  | { ok: false; error: "over_client_limit"; activeClients: number; limit: number }
> {
  const provider = getBillingProvider();
  const newPriceRef = provider.resolvePriceRef({ kind: "coach", plan });
  if (!newPriceRef) return { ok: false, error: "price_missing" };

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT plan, status, trial_ends_at, billing_subscription_ref FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
    .bind(coachId)
    .first<{ plan: string; status: string; trial_ends_at: string | null; billing_subscription_ref: string | null }>();

  const live = !!sub && (sub.status === "active" ||
    (sub.status === "trialing" && (!sub.trial_ends_at || new Date(sub.trial_ends_at) > new Date())));
  // In-place switch needs a real provider subscription. A coach with no live sub
  // should run checkout (initial selection), not a plan change.
  if (!live || !sub!.billing_subscription_ref) return { ok: false, error: "no_active_subscription" };
  if (sub!.plan === plan) return { ok: false, error: "same_plan" };

  // Block a downgrade that would leave the coach OVER the new plan's client cap.
  // The webhook lowers `client_limit` on the resulting subscription.updated, but
  // existing connections are never severed — so without this guard a coach could
  // drop to a cheaper tier while keeping more clients than it allows (new invites
  // get blocked, but the excess clients keep access at the lower price). Pro is
  // effectively unlimited so this never trips on an upgrade to/within Pro.
  const newLimit = clientLimitForPlan(plan);
  const activeRow = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS n FROM coach_connections WHERE coach_id = ? AND status = 'active'")
    .bind(coachId)
    .first<{ n: number }>();
  const activeClients = activeRow?.n ?? 0;
  if (activeClients > newLimit) {
    return { ok: false, error: "over_client_limit", activeClients, limit: newLimit };
  }

  await provider.changePlan(sub!.billing_subscription_ref, newPriceRef);
  return { ok: true };
}

/** Client-limit-for-plan re-export so callers don't need two imports. */
export { clientLimitForPlan };
