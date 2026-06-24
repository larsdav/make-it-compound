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
export type ConsumerTier = "base" | "plus";

/**
 * Switch a consumer's plan/tier IN PLACE on their existing subscription —
 * monthly↔annual (cycle), base↔Plus (feature tier), or both. Mirrors
 * `changeCoachPlan`: Paddle's customer portal can't self-serve plan switches
 * (it only offers cancel), so we drive the change through the provider API
 * (`changePlan` = a PATCH on the SAME subscription). The resulting
 * `subscription.updated` webhook is what writes the new plan/tier (and tracks
 * the upgrade/downgrade event) — this never writes the row itself.
 *
 * Crucially, a tier change goes through HERE (in-place PATCH), NOT a fresh
 * checkout: a second checkout would create a DUPLICATE Paddle subscription and
 * the user would be billed twice (the base sub is orphaned in our DB but stays
 * live in Paddle). The on-ramp `UpgradeToPlus` CTA tries this first and only
 * falls back to checkout when there's genuinely no subscription to upgrade.
 *
 * `target` specifies only the axis (cycle and/or tier) to CHANGE; the other is
 * preserved from the current row — so a cycle switch keeps Plus as Plus, and a
 * tier switch keeps the existing billing cycle. Returns a stable error rather
 * than throwing so the route can map it to a status/copy.
 */
export async function changeConsumerPlan(
  userId: string,
  target: { plan?: ConsumerPlan; tier?: ConsumerTier },
): Promise<{ ok: true } | { ok: false; error: "no_active_subscription" | "same_plan" | "price_missing" }> {
  const provider = getBillingProvider();

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT plan, plan_tier, status, trial_ends_at, billing_subscription_ref FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ plan: string | null; plan_tier: string | null; status: string; trial_ends_at: string | null; billing_subscription_ref: string | null }>();

  const live = !!sub && (sub.status === "active" ||
    (sub.status === "trialing" && (!sub.trial_ends_at || new Date(sub.trial_ends_at) > new Date())));
  // In-place switch needs a real provider subscription. A user with no live
  // billing subscription (e.g. cancelled, or a brand-new pre-checkout state)
  // should run checkout to start one, not a plan change.
  if (!live || !sub!.billing_subscription_ref) return { ok: false, error: "no_active_subscription" };

  // Resolve the EFFECTIVE target: change only the axis the caller specified,
  // keep the other from the current row. (DB stores the cycle in `plan` and the
  // feature tier in `plan_tier`; anything not 'annual'/'plus' defaults safely.)
  const currentPlan: ConsumerPlan = sub!.plan === "annual" ? "annual" : "monthly";
  const currentTier: ConsumerTier = sub!.plan_tier === "plus" ? "plus" : "base";
  const nextPlan = target.plan ?? currentPlan;
  const nextTier = target.tier ?? currentTier;
  if (nextPlan === currentPlan && nextTier === currentTier) return { ok: false, error: "same_plan" };

  const newPriceRef = provider.resolvePriceRef({ kind: "consumer", plan: nextPlan, tier: nextTier });
  if (!newPriceRef) return { ok: false, error: "price_missing" };

  await provider.changePlan(sub!.billing_subscription_ref, newPriceRef);

  // Optimistically reflect the new tier in the gate cache so feature gates
  // (isPlusTier → Ask AI, investing, tax export, home-value AVM) flip
  // IMMEDIATELY — the user doesn't wait on Paddle's `subscription.updated`
  // webhook (a few seconds) plus the 300s gate-cache TTL to re-warm. The
  // webhook stays the single source of truth: it overwrites D1 and busts this
  // key moments later, reconciling any divergence. Only `plan_tier` gates
  // access (the billing cycle isn't gated), so that's all we patch here.
  // Best-effort + own-cache only (a household member can't reach this — they
  // have no own live sub; members reconcile via the webhook's household bust).
  if (env.KV_CACHE && nextTier !== currentTier) {
    try {
      const { getCachedGateRows, setCachedGateRows } = await import("@/lib/subscription");
      const cached = await getCachedGateRows(env.KV_CACHE, userId);
      if (cached?.sub) {
        await setCachedGateRows(env.KV_CACHE, userId, {
          ...cached,
          sub: { ...cached.sub, plan_tier: nextTier },
        });
      }
    } catch {
      // Non-fatal — the webhook reconciles the cache shortly regardless.
    }
  }

  return { ok: true };
}
