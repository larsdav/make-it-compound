/**
 * Google Play subscription sync — the SOLE WRITER of
 * `billing_provider='google'` subscriptions rows (the Google twin of
 * lib/billing/apple/sync.ts; specs/subscriptions-and-billing.md §Store
 * billing).
 *
 * Both entry points route here:
 *   • POST /api/webhooks/google-play   — RTDN via Cloud Pub/Sub push
 *   • POST /api/billing/google/verify  — the app, right after a purchase
 *
 * Fetch-truth-then-write: the caller supplies a purchase token; authoritative
 * state comes from the Play Developer API (play-api.ts trust model), so the
 * helper is idempotent — replays and races converge on the same row.
 *
 * THE GOOGLE-CRITICAL LINE: a purchase must be ACKNOWLEDGED within 3 days of
 * purchase or Google auto-refunds and revokes it. This writer acknowledges
 * immediately after granting entitlement; an ack failure is surfaced in the
 * outcome (`acknowledged: false`) so the webhook can fail the event and ride
 * Pub/Sub's redelivery as the retry loop.
 *
 * Deliberate differences from the Paddle path (same as Apple):
 *   • NO referral grant — rewards are Paddle-side discounts that cannot
 *     attach to a store-billed sub.
 *   • NO renewal-receipt email — Google Play emails its own receipts.
 *   • trial_ends_at stays NULL — no Play offers are configured (the local
 *     card-free trial already covers trials; a Play free trial would
 *     double-stack).
 */

import { logger } from "@/lib/log";
import { track } from "@/lib/analytics/track";
import { writeMetric } from "@/lib/analytics/metric";
import { classifyGooglePlayProduct, type StorePlan, type StoreTier } from "./products";
import {
  googlePlayConfig,
  fetchGoogleSubscriptionState,
  acknowledgeGooglePurchase,
  type GoogleSubscriptionState,
} from "./play-api";

const log = logger.child({ module: "billing.google.sync" });

type D1 = import("@cloudflare/workers-types").D1Database;
type KV = import("@cloudflare/workers-types").KVNamespace;
type Q  = import("@cloudflare/workers-types").Queue<unknown>;
type AE = import("@cloudflare/workers-types").AnalyticsEngineDataset;

/** Structural subset of the worker env — mirrors AppleSyncEnv. */
export interface GoogleSyncEnv {
  DB_CORE:     D1;
  KV_CACHE:    KV;
  EMAIL_QUEUE: Q;
  ANALYTICS?:  AE;
}

export type GoogleSyncOutcome =
  | { outcome: "written"; userId: string; status: LocalStatus; plan: StorePlan; tier: StoreTier; created: boolean; acknowledged: boolean }
  | { outcome: "not_found" }
  | { outcome: "pending" }
  | { outcome: "unknown_product"; productId: string | null; basePlanId: string | null }
  | { outcome: "provider_conflict"; userId: string }
  | { outcome: "wrong_account" }
  | { outcome: "unmatched"; purchaseToken: string };

type LocalStatus = "active" | "trialing" | "past_due" | "cancelled" | "paused";

/**
 * Play subscriptionState → local status enum. Two states carry MANDATED
 * entitlement behavior: IN_GRACE_PERIOD keeps access while Google retries
 * payment; ON_HOLD requires access revoked.
 *   ACTIVE          → active
 *   IN_GRACE_PERIOD → active   (Google requires access retained)
 *   CANCELED        → active while paid-through (cancel-at-period-end set by
 *                     the caller); cancelled once past expiry
 *   ON_HOLD         → past_due (Google requires access revoked)
 *   PAUSED          → paused   (the pause feature is OFF in Play Console;
 *                     mapping reserved so an unexpected pause degrades sanely)
 *   EXPIRED         → cancelled
 * Unknown values map to cancelled: an unrecognized state revokes cleanly
 * rather than granting (mirrors mapAppleStatus's default).
 * PENDING never reaches this map — the sync returns `pending` with no write.
 */
export function mapGoogleSubscriptionState(
  subscriptionState: string,
  expiryTimeMs: number | null,
  nowMs: number,
): LocalStatus {
  switch (subscriptionState) {
    case "SUBSCRIPTION_STATE_ACTIVE":          return "active";
    case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD": return "active";
    case "SUBSCRIPTION_STATE_CANCELED":
      return expiryTimeMs != null && expiryTimeMs > nowMs ? "active" : "cancelled";
    case "SUBSCRIPTION_STATE_ON_HOLD":         return "past_due";
    case "SUBSCRIPTION_STATE_PAUSED":          return "paused";
    case "SUBSCRIPTION_STATE_EXPIRED":         return "cancelled";
    default:                                   return "cancelled";
  }
}

/** Statuses that make a ref-carrying row "live" for the conflict guard. */
const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "paused"]);

interface ExistingRow {
  user_id:                  string;
  billing_provider:         string;
  billing_subscription_ref: string | null;
  status:                   string;
  plan:                     string | null;
}

/**
 * Fetch authoritative state for `purchaseToken` and upsert the user's
 * subscriptions row. `opts.authenticatedUserId` is set on the verify path;
 * the webhook path correlates via existing row → obfuscated account id.
 */
export async function syncGoogleSubscription(
  env: GoogleSyncEnv,
  purchaseToken: string,
  opts: { authenticatedUserId?: string } = {},
): Promise<GoogleSyncOutcome> {
  const cfg = googlePlayConfig();
  if (!cfg) throw new Error("google_play_not_configured");

  const state = await fetchGoogleSubscriptionState(cfg, purchaseToken);
  if (!state) return { outcome: "not_found" };

  // A slow payment method (PENDING) has not completed purchase — nothing to
  // entitle yet, and acknowledging is invalid. The SUBSCRIPTION_PURCHASED
  // RTDN that fires on completion re-syncs and writes then.
  if (state.subscriptionState === "SUBSCRIPTION_STATE_PENDING") {
    log.info("google_sync_pending", { productId: state.productId });
    return { outcome: "pending" };
  }

  const product = classifyGooglePlayProduct(state.productId, state.basePlanId);
  if (!product) {
    // Same contract as Paddle's unclassified-price drop: never guess a row.
    log.error("unclassified_google_product", {
      productId:  state.productId,
      basePlanId: state.basePlanId,
      fingerprint: ["billing", "unclassified_google_product"],
    });
    return { outcome: "unknown_product", productId: state.productId, basePlanId: state.basePlanId };
  }

  if (state.isTestPurchase) {
    // License-tester purchase — full behavior on purpose (that's how G5
    // verification exercises the real pipeline); marker for log triage.
    log.info("google_test_purchase", { productId: state.productId });
  }

  const nowMs = Date.now();
  const localStatus = mapGoogleSubscriptionState(state.subscriptionState, state.expiryTimeMs, nowMs);

  // ── Correlation ladder ──────────────────────────────────────────────────
  // 1. Existing row bound to this purchase token — or to the token this one
  //    SUPERSEDED (upgrade/resubscribe rotates the token; linkedPurchaseToken
  //    names the old one, and the row must follow the rotation).
  const rowByRef = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(state.purchaseToken)
    .first<{ user_id: string }>();
  let userId: string | null = rowByRef?.user_id ?? null;

  if (!userId && state.linkedPurchaseToken) {
    const rowByLinked = await env.DB_CORE
      .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
      .bind(state.linkedPurchaseToken)
      .first<{ user_id: string }>();
    userId = rowByLinked?.user_id ?? null;
  }

  // 2. Verify path: the authenticated caller. obfuscatedExternalAccountId
  //    was stamped by OUR app at purchase time with the purchaser's user id —
  //    a mismatch means the purchase belongs to a different Compound account
  //    (restore on the wrong login); refuse rather than re-home it.
  if (opts.authenticatedUserId) {
    const token = state.obfuscatedAccountId;
    if (token && token !== opts.authenticatedUserId) {
      log.warn("google_verify_wrong_account", { caller: opts.authenticatedUserId });
      return { outcome: "wrong_account" };
    }
    if (userId && userId !== opts.authenticatedUserId) {
      log.warn("google_verify_wrong_account", {
        caller:  opts.authenticatedUserId,
        boundTo: userId,
      });
      return { outcome: "wrong_account" };
    }
    userId = userId ?? opts.authenticatedUserId;
  }

  // 3. Webhook path: obfuscated account id, validated against a real profile
  //    so a stray/foreign value can never mint a subscriptions row.
  if (!userId && state.obfuscatedAccountId) {
    const profile = await env.DB_CORE
      .prepare("SELECT id FROM profiles WHERE id = ? LIMIT 1")
      .bind(state.obfuscatedAccountId)
      .first<{ id: string }>();
    userId = profile?.id ?? null;
  }

  if (!userId) {
    log.error("google_sync_unmatched", {
      hasObfuscatedAccountId: state.obfuscatedAccountId != null,
      fingerprint: ["billing", "google_sync_unmatched"],
    });
    return { outcome: "unmatched", purchaseToken: state.purchaseToken };
  }

  // ── Provider-conflict guard (single-writer-per-provider) ────────────────
  // A LIVE, ref-carrying row of ANOTHER provider (a real Paddle sub, a live
  // Apple sub) is owned by that provider's writer — never clobber it. The
  // bootstrap card-free trial row (provider 'paddle' by column default, refs
  // NULL) and any lapsed/cancelled row are takeover-able — that's the normal
  // first-purchase and win-back path.
  const existing = await env.DB_CORE
    .prepare(
      "SELECT user_id, billing_provider, billing_subscription_ref, status, plan FROM subscriptions WHERE user_id = ? LIMIT 1",
    )
    .bind(userId)
    .first<ExistingRow>();

  if (
    existing &&
    existing.billing_provider !== "google" &&
    existing.billing_subscription_ref !== null &&
    LIVE_STATUSES.has(existing.status)
  ) {
    log.error("google_provider_conflict", {
      userId,
      otherProvider: existing.billing_provider,
      otherStatus:   existing.status,
      fingerprint: ["billing", "google_provider_conflict"],
    });
    return { outcome: "provider_conflict", userId };
  }

  // ── Row write ───────────────────────────────────────────────────────────
  const nowIso     = new Date(nowMs).toISOString();
  const expiresIso = state.expiryTimeMs != null ? new Date(state.expiryTimeMs).toISOString() : null;
  const cancelAtPeriodEnd =
    localStatus === "active" &&
    (state.subscriptionState === "SUBSCRIPTION_STATE_CANCELED" || state.autoRenewEnabled === false)
      ? 1
      : 0;
  const cancelAt    = cancelAtPeriodEnd === 1 ? expiresIso : null;
  const cancelledAt = localStatus === "cancelled" ? (expiresIso ?? nowIso) : null;

  await env.DB_CORE
    .prepare(
      `INSERT INTO subscriptions
         (id, user_id, billing_provider, billing_customer_ref, billing_subscription_ref,
          plan, plan_tier, status,
          trial_ends_at, current_period_ends_at, cancelled_at,
          cancel_at_period_end, cancel_at)
       VALUES (?, ?, 'google', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         billing_provider         = 'google',
         billing_customer_ref     = excluded.billing_customer_ref,
         billing_subscription_ref = excluded.billing_subscription_ref,
         plan                     = excluded.plan,
         plan_tier                = excluded.plan_tier,
         status                   = excluded.status,
         -- Play trials don't exist (no offers configured) — clear any stale
         -- local trial deadline from the bootstrap free_trial row taken over.
         trial_ends_at            = NULL,
         current_period_ends_at   = excluded.current_period_ends_at,
         cancelled_at             = excluded.cancelled_at,
         cancel_at_period_end     = excluded.cancel_at_period_end,
         cancel_at                = excluded.cancel_at,
         -- Entitlement-loss stamp (0103): same set-once/clear semantics as
         -- the Paddle webhook — cleared on recovery, first stamp preserved.
         entitlement_lost_at      = CASE
           WHEN excluded.status IN ('active', 'trialing') THEN NULL
           ELSE COALESCE(subscriptions.entitlement_lost_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         END,
         -- Comp grant (0148) is cleared the moment a REAL subscription lands
         -- on the row — same rule as the Paddle webhook; a webhook/sync only
         -- ever CLEARS comp, never grants it.
         comp_reason              = NULL,
         comp_granted_by          = NULL,
         comp_granted_at          = NULL,
         updated_at               = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      state.obfuscatedAccountId,
      state.purchaseToken,
      product.plan,
      product.tier,
      localStatus,
      expiresIso,
      cancelledAt,
      cancelAtPeriodEnd,
      cancelAt,
    )
    .run();

  writeMetric(env, "billing.subscription.upserted", { label1: product.plan, label2: `google:${localStatus}` });

  // ── ACKNOWLEDGE (the 3-day auto-refund guard) ───────────────────────────
  // Entitlement is granted the moment the row above lands; acknowledge
  // immediately. Failure is loud but non-throwing: the row write must stand,
  // and the webhook route turns `acknowledged:false` into a failed event so
  // Pub/Sub redelivery retries the ack via this same idempotent path (the
  // verify path's safety net is the SUBSCRIPTION_PURCHASED RTDN, which
  // always follows a purchase).
  let acknowledged = true;
  if (
    state.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING" &&
    localStatus === "active" &&
    state.productId
  ) {
    try {
      await acknowledgeGooglePurchase(cfg, state.productId, state.purchaseToken);
    } catch (err) {
      acknowledged = false;
      log.error("google_ack_failed", {
        userId,
        productId: state.productId,
        err,
        fingerprint: ["billing", "google_ack_failed"],
      });
      writeMetric(env, "billing.google.ack_failed", { label1: state.productId });
    }
  }

  // Gate caches: the user + every household member riding this sub.
  const { invalidateHouseholdGateCaches } = await import("@/lib/subscription");
  await invalidateHouseholdGateCaches(env, userId);

  const priorStatus = existing?.status ?? null;
  const created     = existing == null;

  // First PAID Google sub (fresh row or bootstrap-trial conversion).
  if (localStatus === "active" && (created || existing?.plan === "free_trial")) {
    track(env, "subscription_started", { userId, planTier: product.plan, metadata: { provider: "google" } });
    track(env, product.plan === "annual" ? "annual_plan_selected" : "monthly_plan_selected", {
      userId,
      planTier: product.plan,
      metadata: { provider: "google" },
    });
  }

  // ── Transition side effects (mirror the Apple sync) ─────────────────────

  // Entering past_due (ON_HOLD): notify once per billing window. Payment
  // methods are managed in Google Play — copy must not point at the web.
  if (localStatus === "past_due" && priorStatus !== "past_due") {
    const { notify } = await import("@/lib/notifications");
    await notify({
      userId,
      type:     "subscription_payment_failed",
      dedupeId: `payment-failed-google-${userId}-${expiresIso ?? "unknown"}`,
      title:    "Payment issue with your subscription",
      body:     "Google Play couldn't process your subscription payment. Update your payment method in the Play Store to keep your account active.",
      actionUrl: "/app/settings/billing",
    }).catch((err) => log.error("google_past_due_notify_failed", { userId, err }));
  }

  // Entering cancelled: the churn-teardown block, gated by the SAME
  // bundled-access guard as the Paddle/Apple handlers — a user still covered
  // (household / coach bundle / sponsored seat / founder) is NOT churning;
  // skip Plaid revoke + lifecycle + email.
  if (localStatus === "cancelled" && priorStatus !== "cancelled" && priorStatus !== null) {
    track(env, "subscription_cancelled", { userId, metadata: { provider: "google" } });

    const { isEntitledToApp } = await import("@/lib/billing/entitlement");
    if (await isEntitledToApp(env, userId, null)) {
      log.info("google_cancelled_still_entitled", { userId });
    } else {
      const { revokeAllUserPlaidItems } = await import("@/lib/plaid/revoke");
      await revokeAllUserPlaidItems(userId, "subscription_cancelled").catch((err) => {
        log.error("google_plaid_revocation_failed", { userId, err });
      });

      const { applyCancellationLifecycle } = await import("@/lib/billing/cancellation-lifecycle");
      await applyCancellationLifecycle(env, userId);

      await env.EMAIL_QUEUE.send({ type: "subscription_cancelled", userId }).catch((err) =>
        log.error("google_cancelled_email_enqueue_failed", { userId, err }),
      );
    }
  }

  // Recovering from a full local cancellation (win-back through Play):
  // restore the archived budget setup, un-pause the coach link.
  if (priorStatus === "cancelled" && (localStatus === "active" || localStatus === "trialing")) {
    const { applyReactivationLifecycle } = await import("@/lib/billing/cancellation-lifecycle");
    const reactivation = await applyReactivationLifecycle(env, userId);
    track(env, "subscription_reactivated", {
      userId,
      planTier: product.plan,
      metadata: { provider: "google", expired: String(reactivation.expired) },
    });
  }

  return { outcome: "written", userId, status: localStatus, plan: product.plan, tier: product.tier, created, acknowledged };
}

/** Re-exported for route/tests symmetry with the Apple module. */
export type { GoogleSubscriptionState };
