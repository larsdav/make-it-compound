/**
 * Consumer (individual) billing helpers.
 *
 * The webhook handler in app/api/webhooks/paddle owns all writes to the
 * `subscriptions` table (single-writer invariant). Helpers here drive outbound
 * provider calls only; the canonical state lands via the resulting
 * `subscription.updated` webhook.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider } from "@/lib/billing";

export type ConsumerPlan = "monthly" | "annual";

/**
 * Switch a consumer's plan IN PLACE (monthly↔annual) on their existing
 * subscription. Mirrors `changeCoachPlan` — Paddle's customer portal can't
 * self-serve plan switches (it only offers cancel), so we drive the change
 * through the provider API. The resulting `subscription.updated` webhook is
 * what writes the new plan (and tracks the upgrade/downgrade event) — this
 * never writes the row itself. Returns a stable error rather than throwing so
 * the route can map it to a status/copy.
 */
export async function changeConsumerPlan(
  userId: string,
  plan: ConsumerPlan,
): Promise<{ ok: true } | { ok: false; error: "no_active_subscription" | "same_plan" | "price_missing" }> {
  const provider = getBillingProvider();
  const newPriceRef = provider.resolvePriceRef({ kind: "consumer", plan });
  if (!newPriceRef) return { ok: false, error: "price_missing" };

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT plan, status, trial_ends_at, billing_subscription_ref FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ plan: string | null; status: string; trial_ends_at: string | null; billing_subscription_ref: string | null }>();

  const live = !!sub && (sub.status === "active" ||
    (sub.status === "trialing" && (!sub.trial_ends_at || new Date(sub.trial_ends_at) > new Date())));
  // In-place switch needs a real provider subscription. A user still on the
  // no-card local free trial (no billing_subscription_ref yet) should run
  // checkout to choose monthly/annual, not a plan change.
  if (!live || !sub!.billing_subscription_ref) return { ok: false, error: "no_active_subscription" };
  if (sub!.plan === plan) return { ok: false, error: "same_plan" };

  await provider.changePlan(sub!.billing_subscription_ref, newPriceRef);
  return { ok: true };
}
