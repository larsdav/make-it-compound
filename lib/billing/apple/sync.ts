/**
 * Apple subscription sync — the SOLE WRITER of `billing_provider='apple'`
 * subscriptions rows (the Apple-side twin of the Paddle webhook's
 * single-writer contract; specs/subscriptions-and-billing.md §Apple IAP).
 *
 * Both entry points route here:
 *   • POST /api/webhooks/apple        — App Store Server Notifications V2
 *   • POST /api/billing/apple/verify  — the app, right after a purchase
 *
 * Fetch-truth-then-write: the caller supplies any transaction id belonging
 * to the subscription; authoritative state comes from the App Store Server
 * API (server-api.ts trust model), so the helper is idempotent — replays and
 * races converge on the same row.
 *
 * Deliberate differences from the Paddle path:
 *   • NO referral grant — referral rewards are Paddle-side discounts
 *     (provider.applyReferralDiscount) that cannot attach to an Apple-billed
 *     sub; conversions via Apple simply don't qualify (spec-documented).
 *   • NO renewal-receipt email — the App Store emails its own receipts;
 *     enqueueing subscription_renewed would double-mail the user.
 *   • trial_ends_at stays NULL — no Apple intro offers are configured (the
 *     local card-free trial already covers trials).
 */

import { logger } from "@/lib/log";
import { track } from "@/lib/analytics/track";
import { writeMetric } from "@/lib/analytics/metric";
import { classifyAppleProduct, type StorePlan, type StoreTier } from "./products";
import {
  appleIapConfig,
  fetchAppleSubscriptionState,
  type AppleSubscriptionState,
} from "./server-api";

const log = logger.child({ module: "billing.apple.sync" });

type D1 = import("@cloudflare/workers-types").D1Database;
type KV = import("@cloudflare/workers-types").KVNamespace;
type Q  = import("@cloudflare/workers-types").Queue<unknown>;
type AE = import("@cloudflare/workers-types").AnalyticsEngineDataset;

/** Structural subset of the worker env — mirrors LifecycleEnv + analytics. */
export interface AppleSyncEnv {
  DB_CORE:     D1;
  KV_CACHE:    KV;
  EMAIL_QUEUE: Q;
  ANALYTICS?:  AE;
}

export type AppleSyncOutcome =
  | { outcome: "written"; userId: string; status: LocalStatus; plan: StorePlan; tier: StoreTier; created: boolean }
  | { outcome: "not_found" }
  | { outcome: "unknown_product"; productId: string }
  | { outcome: "family_shared" }
  | { outcome: "provider_conflict"; userId: string }
  | { outcome: "wrong_account" }
  | { outcome: "unmatched"; originalTransactionId: string };

type LocalStatus = "active" | "trialing" | "past_due" | "cancelled" | "paused";

/**
 * Apple status int → local status enum.
 *   1 active → active
 *   2 expired → cancelled (voluntary churn or exhausted billing retry)
 *   3 billing retry → past_due (access denied, same as Paddle dunning)
 *   4 grace period → active (unreachable v1 — grace is OFF in ASC — but if
 *     ever enabled Apple REQUIRES entitlement retained, so map it granting)
 *   5 revoked → cancelled (refund — entitlement lost now)
 * Unknown values map to cancelled: an unrecognized state revokes cleanly
 * rather than granting (mirrors paddleStatus's default).
 */
export function mapAppleStatus(status: number): LocalStatus {
  switch (status) {
    case 1: return "active";
    case 2: return "cancelled";
    case 3: return "past_due";
    case 4: return "active";
    case 5: return "cancelled";
    default: return "cancelled";
  }
}

/** Paddle statuses that make a ref-carrying row "live" for the conflict guard. */
const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "paused"]);

interface ExistingRow {
  user_id:                  string;
  billing_provider:         string;
  billing_subscription_ref: string | null;
  status:                   string;
  plan:                     string | null;
}

/**
 * Fetch authoritative state for `transactionId` and upsert the user's
 * subscriptions row. `opts.authenticatedUserId` is set on the verify path
 * (the caller's identity anchors correlation); the webhook path correlates
 * via existing row → appAccountToken.
 */
export async function syncAppleSubscription(
  env: AppleSyncEnv,
  transactionId: string,
  opts: { authenticatedUserId?: string } = {},
): Promise<AppleSyncOutcome> {
  const cfg = appleIapConfig();
  if (!cfg) throw new Error("apple_iap_not_configured");

  const state = await fetchAppleSubscriptionState(cfg, transactionId);
  if (!state) return { outcome: "not_found" };

  const product = classifyAppleProduct(state.productId);
  if (!product) {
    // Same contract as Paddle's unclassified-price drop: never guess a row.
    log.error("unclassified_apple_product", {
      productId:             state.productId,
      originalTransactionId: state.originalTransactionId,
      fingerprint: ["billing", "unclassified_apple_product"],
    });
    return { outcome: "unknown_product", productId: state.productId };
  }

  // Family Sharing is OFF on every product (decision log #4) — an entitlement
  // arriving as FAMILY_SHARED means the ASC toggle was flipped (irreversibly).
  // Alert loudly and never entitle it.
  if (state.ownershipType === "FAMILY_SHARED") {
    log.error("apple_family_shared_transaction", {
      originalTransactionId: state.originalTransactionId,
      fingerprint: ["billing", "apple_family_shared_transaction"],
    });
    return { outcome: "family_shared" };
  }

  const localStatus = mapAppleStatus(state.status);

  // ── Correlation ladder ──────────────────────────────────────────────────
  // 1. Existing row already bound to this Apple subscription.
  const rowByRef = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(state.originalTransactionId)
    .first<{ user_id: string }>();
  let userId: string | null = rowByRef?.user_id ?? null;

  // 2. Verify path: the authenticated caller. appAccountToken was stamped by
  //    OUR app at purchase time with the purchaser's user id — a mismatch
  //    means this transaction belongs to a different Compound account
  //    (restore on the wrong login); refuse rather than re-home it.
  if (opts.authenticatedUserId) {
    const token = state.appAccountToken;
    if (token && token !== opts.authenticatedUserId) {
      log.warn("apple_verify_wrong_account", {
        originalTransactionId: state.originalTransactionId,
        caller:                opts.authenticatedUserId,
      });
      return { outcome: "wrong_account" };
    }
    if (userId && userId !== opts.authenticatedUserId) {
      log.warn("apple_verify_wrong_account", {
        originalTransactionId: state.originalTransactionId,
        caller:                opts.authenticatedUserId,
        boundTo:               userId,
      });
      return { outcome: "wrong_account" };
    }
    userId = userId ?? opts.authenticatedUserId;
  }

  // 3. Webhook path: appAccountToken, validated against a real profile so a
  //    stray/foreign UUID can never mint a subscriptions row.
  if (!userId && state.appAccountToken) {
    const profile = await env.DB_CORE
      .prepare("SELECT id FROM profiles WHERE id = ? LIMIT 1")
      .bind(state.appAccountToken)
      .first<{ id: string }>();
    userId = profile?.id ?? null;
  }

  if (!userId) {
    log.error("apple_sync_unmatched", {
      originalTransactionId: state.originalTransactionId,
      hasAppAccountToken:    state.appAccountToken != null,
      fingerprint: ["billing", "apple_sync_unmatched"],
    });
    return { outcome: "unmatched", originalTransactionId: state.originalTransactionId };
  }

  // ── Provider-conflict guard (single-writer-per-provider) ────────────────
  // A LIVE, ref-carrying row of ANOTHER provider (a real Paddle sub, a live
  // Google Play sub) is owned by that provider's writer — never clobber it
  // (the mobile purchase UI hides itself from covered users, so reaching
  // here is an anomaly worth a human). The bootstrap card-free trial row
  // (provider 'paddle' by column default, refs NULL) and any lapsed/
  // cancelled row are takeover-able — that's the normal first-purchase and
  // win-back path.
  const existing = await env.DB_CORE
    .prepare(
      "SELECT user_id, billing_provider, billing_subscription_ref, status, plan FROM subscriptions WHERE user_id = ? LIMIT 1",
    )
    .bind(userId)
    .first<ExistingRow>();

  if (
    existing &&
    existing.billing_provider !== "apple" &&
    existing.billing_subscription_ref !== null &&
    LIVE_STATUSES.has(existing.status)
  ) {
    log.error("apple_provider_conflict", {
      userId,
      originalTransactionId: state.originalTransactionId,
      otherProvider:         existing.billing_provider,
      otherStatus:           existing.status,
      fingerprint: ["billing", "apple_provider_conflict"],
    });
    return { outcome: "provider_conflict", userId };
  }

  // ── Row write ───────────────────────────────────────────────────────────
  const nowIso     = new Date().toISOString();
  const expiresIso = state.expiresDateMs != null ? new Date(state.expiresDateMs).toISOString() : null;
  const cancelAtPeriodEnd = state.autoRenewStatus === 0 && localStatus === "active" ? 1 : 0;
  const cancelAt          = cancelAtPeriodEnd === 1 ? expiresIso : null;
  const cancelledAt =
    state.revocationDateMs != null
      ? new Date(state.revocationDateMs).toISOString()
      : localStatus === "cancelled"
        ? (expiresIso ?? nowIso)
        : null;

  await env.DB_CORE
    .prepare(
      `INSERT INTO subscriptions
         (id, user_id, billing_provider, billing_customer_ref, billing_subscription_ref,
          plan, plan_tier, status,
          trial_ends_at, current_period_ends_at, cancelled_at,
          cancel_at_period_end, cancel_at)
       VALUES (?, ?, 'apple', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         billing_provider         = 'apple',
         billing_customer_ref     = excluded.billing_customer_ref,
         billing_subscription_ref = excluded.billing_subscription_ref,
         plan                     = excluded.plan,
         plan_tier                = excluded.plan_tier,
         status                   = excluded.status,
         -- Apple trials don't exist (no intro offers) — clear any stale local
         -- trial deadline from the bootstrap free_trial row being taken over.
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
      state.appAccountToken,
      state.originalTransactionId,
      product.plan,
      product.tier,
      localStatus,
      expiresIso,
      cancelledAt,
      cancelAtPeriodEnd,
      cancelAt,
    )
    .run();

  writeMetric(env, "billing.subscription.upserted", { label1: product.plan, label2: `apple:${localStatus}` });

  // Gate caches: the user + every household member riding this sub.
  const { invalidateHouseholdGateCaches } = await import("@/lib/subscription");
  await invalidateHouseholdGateCaches(env, userId);

  const priorStatus = existing?.status ?? null;
  const created     = existing == null;

  // First PAID Apple sub (fresh row or bootstrap-trial conversion).
  if (localStatus === "active" && (created || existing?.plan === "free_trial")) {
    track(env, "subscription_started", { userId, planTier: product.plan, metadata: { provider: "apple" } });
    track(env, product.plan === "annual" ? "annual_plan_selected" : "monthly_plan_selected", {
      userId,
      planTier: product.plan,
      metadata: { provider: "apple" },
    });
  }

  // ── Transition side effects (mirror the Paddle handlers) ────────────────

  // Entering past_due: notify the user once per billing window. Payment
  // methods are managed in the App Store — copy must not point at the web.
  if (localStatus === "past_due" && priorStatus !== "past_due") {
    const { notify } = await import("@/lib/notifications");
    await notify({
      userId,
      type:     "subscription_payment_failed",
      dedupeId: `payment-failed-apple-${state.originalTransactionId}-${expiresIso ?? "unknown"}`,
      title:    "Payment issue with your subscription",
      body:     "The App Store couldn't process your subscription payment. Update your payment method in your App Store settings to keep your account active.",
      actionUrl: "/app/settings/billing",
    }).catch((err) => log.error("apple_past_due_notify_failed", { userId, err }));
  }

  // Entering cancelled: the churn-teardown block, gated by the SAME
  // bundled-access guard as the Paddle subscription_deleted handler — a user
  // still covered (household / coach bundle / sponsored seat / founder) is
  // NOT churning; skip Plaid revoke + lifecycle + email.
  if (localStatus === "cancelled" && priorStatus !== "cancelled" && priorStatus !== null) {
    track(env, "subscription_cancelled", { userId, metadata: { provider: "apple" } });

    const { isEntitledToApp } = await import("@/lib/billing/entitlement");
    if (await isEntitledToApp(env, userId, null)) {
      log.info("apple_cancelled_still_entitled", { userId });
    } else {
      const { revokeAllUserPlaidItems } = await import("@/lib/plaid/revoke");
      await revokeAllUserPlaidItems(userId, "subscription_cancelled").catch((err) => {
        log.error("apple_plaid_revocation_failed", { userId, err });
      });

      const { applyCancellationLifecycle } = await import("@/lib/billing/cancellation-lifecycle");
      await applyCancellationLifecycle(env, userId);

      await env.EMAIL_QUEUE.send({ type: "subscription_cancelled", userId }).catch((err) =>
        log.error("apple_cancelled_email_enqueue_failed", { userId, err }),
      );
    }
  }

  // Recovering from a full local cancellation (win-back through the App
  // Store): restore the archived budget setup, un-pause the coach link.
  if (priorStatus === "cancelled" && (localStatus === "active" || localStatus === "trialing")) {
    const { applyReactivationLifecycle } = await import("@/lib/billing/cancellation-lifecycle");
    const reactivation = await applyReactivationLifecycle(env, userId);
    track(env, "subscription_reactivated", {
      userId,
      planTier: product.plan,
      metadata: { provider: "apple", expired: String(reactivation.expired) },
    });
  }

  return { outcome: "written", userId, status: localStatus, plan: product.plan, tier: product.tier, created };
}
