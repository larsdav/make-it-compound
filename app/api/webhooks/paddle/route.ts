/**
 * POST /api/webhooks/paddle
 *
 * Billing webhook handler — D1 edition.
 *
 *   1. Read the raw body BEFORE parsing — the processor signs the bytes.
 *   2. `provider.parseWebhook` verifies the signature + maps the processor
 *      event to a processor-neutral `CanonicalBillingEvent` (reject 400 on a
 *      bad signature). All processor-specific parsing lives in the provider.
 *   3. Dedupe by the canonical event id (processors replay on connection error).
 *   4. Dispatch on the canonical event kind — each handler is idempotent
 *      because we upsert by customer/subscription ref.
 *   5. Record the processed event + mirror to the queue.
 *
 * Idempotency: the event id is unique. We record every event in
 * `webhook_events` (compound-audit); a retry of a `processed` (or in-flight
 * `processing`) event is a no-op, while a retry of a `failed`/stuck event
 * RE-RUNS the handler (handlers are idempotent) so a transient error is never
 * permanent. A `dead_letter` retry is acknowledged but raises a distinct alert.
 *
 * NOTE: the handler is processor-neutral and driven by whichever provider
 * `getBillingProvider()` resolves (Paddle today). The `subscriptions` /
 * `coach_subscriptions` ref columns are still named `billing_customer_ref` /
 * `billing_subscription_ref` — they are opaque provider refs (now Paddle ids),
 * deliberately not renamed to avoid a six-DB migration.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import {
  getBillingProvider,
  type CanonicalBillingEvent,
  type CanonicalSubscriptionData,
} from "@/lib/billing";
import { clientLimitForPlan } from "@/lib/coach/billing";
import { writeAuditLog } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { track } from "@/lib/analytics/track";
import {
  recordWebhookEvent,
  markEventProcessed,
  markEventFailed,
} from "@/lib/queue/webhook-events";

const log = logger.child({ module: "api.webhooks.paddle" });

/**
 * In-app churn alert for the platform admin when a customer (or coach)
 * schedules a cancel-at-period-end. Fires only on the no→yes transition so
 * repeated update events don't re-notify. Best-effort — a notify failure must
 * never fail the webhook (the processor would retry the whole envelope and we'd
 * double-apply the canonical state write).
 */
async function notifyAdminOfScheduledCancel(opts: {
  kind:      "consumer" | "coach";
  endsAtIso: string | null;
  subscriptionRefVal: string;
}): Promise<void> {
  try {
    const env = await getEnvAsync();
    // One admin in this model — resolve by role. ADMIN_EMAIL lives only in the
    // JWT layer (profiles has no email column), so role is the join key here.
    const admin = await env.DB_CORE
      .prepare("SELECT id FROM profiles WHERE role = 'admin' LIMIT 1")
      .first<{ id: string }>();
    if (!admin?.id) return;

    const when = opts.endsAtIso
      ? new Date(opts.endsAtIso).toLocaleDateString("en-US", { timeZone: "UTC" })
      : "the end of the billing period";
    const who = opts.kind === "coach" ? "A coach" : "A customer";

    await notify({
      userId:    admin.id,
      type:      "system",
      title:     `${who} scheduled a cancellation`,
      body:      `Their ${opts.kind} subscription is set to cancel on ${when}. They keep access until then.`,
      actionUrl: "/admin",
      // Once per scheduled-cancel window: re-cancelling after a resume (new
      // cancel_at) fires a fresh alert; processor retries of the same window don't.
      dedupeId:  `admin_churn:${opts.subscriptionRefVal}:${opts.endsAtIso ?? "period_end"}`,
      metadata:  { kind: opts.kind, billing_subscription_ref: opts.subscriptionRefVal, ends_at: opts.endsAtIso },
    });
  } catch (err) {
    log.error("admin_churn_notify_failed", { err });
  }
}

async function userIdForCustomer(customerRef: string): Promise<string | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE billing_customer_ref = ? LIMIT 1")
    .bind(customerRef)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

// ── Event handlers ───────────────────────────────────────────────────────────

async function handleSubscriptionUpsert(c: CanonicalSubscriptionData, isCreated: boolean) {
  // Compound for Coaches branch — separate table + lifecycle.
  if (c.productKind === "coach") {
    await upsertCoachSubscription(c, isCreated);
    return;
  }

  // Unclassified price ('unknown'): the sub's plan price id matched NO
  // configured PADDLE_*_PRICE_ID. Writing it through the consumer branch would
  // misfile a coach sub as a consumer row (plan defaulted to 'monthly', tier
  // 'base') and silently mask the config error, so drop it loudly instead —
  // the event is acked, and once the env is fixed Paddle's next event for the
  // sub (or a manual replay) upserts it correctly.
  if (c.productKind !== "consumer") {
    log.error("unclassified_subscription_price", {
      subscriptionRef: c.subscriptionRef,
      priceRef:        c.priceRef,
      status:          c.status,
      // Stable Issue grouping: every occurrence is the same operational
      // problem — a live price id with no matching PADDLE_*_PRICE_ID env.
      fingerprint: ["billing", "unclassified_subscription_price"],
    });
    return;
  }

  const customerId = c.customerRef;
  const plan       = c.plan ?? "monthly";
  const status     = c.status;

  const env = await getEnvAsync();
  // Resolve the user + prior state in one read so we can upsert by user_id,
  // detect a fresh cancel-at-period-end (no→yes) for the admin alert, and
  // detect a reactivation (locally cancelled → active/trialing) for the
  // setup-restore lifecycle.
  const existingRow = await env.DB_CORE
    .prepare("SELECT user_id, plan, status, cancel_at_period_end FROM subscriptions WHERE billing_customer_ref = ? LIMIT 1")
    .bind(customerId)
    .first<{ user_id: string; plan: string | null; status: string; cancel_at_period_end: number | null }>();
  const metaUserId = c.metadata.mic_user_id ?? null;
  // Correlation precedence: an existing subscriptions row (after the first
  // event) → the customer ref we stamped on PROFILES at checkout (the reliable
  // anchor for a brand-new card-required trial whose subscriptions row doesn't
  // exist yet — migration 0108) → the checkout's custom_data (last resort;
  // Paddle doesn't guarantee it propagates onto the subscription).
  let userId = existingRow?.user_id ?? null;
  if (!userId) {
    const profileRow = await env.DB_CORE
      .prepare("SELECT id FROM profiles WHERE billing_customer_ref = ? LIMIT 1")
      .bind(customerId)
      .first<{ id: string }>();
    userId = profileRow?.id ?? metaUserId;
  }
  if (!userId) {
    log.error("cannot_resolve_user_id", { customerId });
    return;
  }

  // Store-billed guard (migration 0149, single-writer-per-provider): a LIVE
  // store-billed row ('apple' today, 'google' later) is owned by that store's
  // sync writer — a Paddle event must never clobber it. Reaching here means a
  // user with an active App Store sub somehow completed a Paddle checkout
  // (the web billing routes 409 `store_billed` to prevent exactly that), so
  // drop + alert for a human instead of double-writing. Lapsed/cancelled
  // store rows fall through — a win-back via web checkout is legitimate and
  // takes the row over (billing_provider is restamped 'paddle' below).
  const providerRow = await env.DB_CORE
    .prepare("SELECT billing_provider, status FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ billing_provider: string; status: string }>();
  if (
    providerRow &&
    providerRow.billing_provider !== "paddle" &&
    ["active", "trialing", "past_due", "paused"].includes(providerRow.status)
  ) {
    log.error("store_billed_row_conflict", {
      userId,
      provider:        providerRow.billing_provider,
      storeStatus:     providerRow.status,
      subscriptionRef: c.subscriptionRef,
      fingerprint: ["billing", "store_billed_row_conflict"],
    });
    return;
  }

  const currentPeriodEndsAt = c.currentPeriodEndsAt;
  const trialEndsAt         = c.trialEndsAt;
  const cancelledAt         = c.cancelledAt;

  // Cancel-at-period-end: the processor keeps status `active` and only sets
  // these. `cancelAt` is the scheduled end; fall back to the period end for display.
  const cancelAtPeriodEnd = c.cancelAtPeriodEnd ? 1 : 0;
  const cancelAt          = c.cancelAt;
  const wasScheduledToCancel = (existingRow?.cancel_at_period_end ?? 0) === 1;
  const newlyScheduledCancel = cancelAtPeriodEnd === 1 && !wasScheduledToCancel;

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO subscriptions
           (id, user_id, billing_customer_ref, billing_subscription_ref, plan, plan_tier, status,
            trial_ends_at, current_period_ends_at, cancelled_at,
            cancel_at_period_end, cancel_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           -- Restamp provider (0149): the store-billed guard above already
           -- refused LIVE store rows, so any row reaching this UPDATE is
           -- Paddle-owned or a legitimate takeover of a lapsed store row.
           billing_provider         = 'paddle',
           billing_customer_ref     = excluded.billing_customer_ref,
           billing_subscription_ref = excluded.billing_subscription_ref,
           plan                   = excluded.plan,
           -- Feature tier (migration 0107) tracks the checkout's price id, so an
           -- upgrade/downgrade between base and Plus restamps it like plan does.
           plan_tier              = excluded.plan_tier,
           status                 = excluded.status,
           trial_ends_at          = excluded.trial_ends_at,
           current_period_ends_at = excluded.current_period_ends_at,
           cancelled_at           = excluded.cancelled_at,
           cancel_at_period_end   = excluded.cancel_at_period_end,
           cancel_at              = excluded.cancel_at,
           -- Entitlement-loss stamp (migration 0103): cleared on recovery to a
           -- granting status, set ONCE on entry to a non-granting one. COALESCE
           -- keeps the first stamp so repeated dunning subscription.updated
           -- events do not reset the reaper grace clock. Trial expiry stays
           -- NULL here and is derived from trial_ends_at by the reaper.
           entitlement_lost_at    = CASE
             WHEN excluded.status IN ('active', 'trialing') THEN NULL
             ELSE COALESCE(subscriptions.entitlement_lost_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
           END,
           -- Comp grant (migration 0148) is cleared the moment a REAL Paddle
           -- subscription lands on this row: a comped user who later checks
           -- out becomes a genuine customer, and leaving comp_reason set
           -- would keep them out of the revenue metrics that filter on it
           -- (lib/admin/metrics.ts). This is the only place outside
           -- lib/billing/comp.ts that writes these columns, and it only ever
           -- clears them — a comp is never GRANTED by a webhook.
           comp_reason            = NULL,
           comp_granted_by        = NULL,
           comp_granted_at        = NULL,
           updated_at             = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .bind(
        crypto.randomUUID(),
        userId,
        customerId,
        c.subscriptionRef,
        plan,
        c.tier,
        status,
        trialEndsAt,
        currentPeriodEndsAt,
        cancelledAt,
        cancelAtPeriodEnd,
        cancelAt,
      )
      .run();
  } catch (err) {
    log.error("subscription_upsert_failed", { err });
    throw err;
  }
  writeMetric(env, "billing.subscription.upserted", { label1: plan, label2: status });

  // Product analytics — fire-and-forget, never awaited.
  if (isCreated) {
    track(env, "subscription_started", { userId, planTier: plan });
    track(env, plan === "annual" ? "annual_plan_selected" : "monthly_plan_selected", { userId, planTier: plan });
    if (status === "trialing") track(env, "trial_started", { userId, planTier: plan });
  } else if (existingRow?.plan && existingRow.plan !== plan) {
    // monthly → annual = upgrade; annual → monthly = downgrade.
    track(
      env,
      plan === "annual" ? "subscription_upgraded" : "subscription_downgraded",
      { userId, planTier: plan, metadata: { from: existingRow.plan } },
    );
  }

  // Fan out to household members — they ride on this (owner's) consumer sub.
  const { invalidateHouseholdGateCaches } = await import("@/lib/subscription");
  await invalidateHouseholdGateCaches(env, userId);

  // Referral reward (growth WS-9): the referee's consumer sub turning PAID
  // active is the qualification moment (D2 — never trial start; the local
  // card-free trial produces no Paddle events at all). Idempotent inside —
  // only a `pending` referrals row transitions, so renewals/updates and
  // duplicate deliveries re-entering here are no-ops. Never throws.
  if (status === "active") {
    const { grantReferralRewardIfEligible, applyDeferredReferrerRewards } = await import("@/lib/referrals");
    await grantReferralRewardIfEligible(env, userId);
    // Deferred referrer rewards (0136): this user may have EARNED a reward
    // earlier that couldn't attach (no paid sub yet / discount slot occupied)
    // — every active-status event is a chance to apply the oldest queued one.
    // Runs AFTER the grant so a same-event referee discount occupies the slot
    // first (the queued reward then simply waits for the next event).
    await applyDeferredReferrerRewards(env, userId);
  }

  // Reactivation: the user resubscribed after a full cancellation (the local
  // row was `cancelled`; this event flips it back to active/trialing —
  // typically a fresh subscription.created from a new checkout). Restores the
  // saved budget setup (or expires it past 12 months), clears the paused coach
  // connection, and notifies household members.
  if (existingRow?.status === "cancelled" && (status === "active" || status === "trialing")) {
    const { applyReactivationLifecycle } = await import("@/lib/billing/cancellation-lifecycle");
    const reactivation = await applyReactivationLifecycle(env, userId);
    track(env, "subscription_reactivated", {
      userId,
      planTier: plan,
      metadata: { expired: String(reactivation.expired), needs_plaid_reconnect: String(reactivation.needsPlaidReconnect) },
    });
  }

  if (newlyScheduledCancel) {
    await notifyAdminOfScheduledCancel({
      kind:        "consumer",
      endsAtIso:   cancelAt ?? currentPeriodEndsAt,
      subscriptionRefVal: c.subscriptionRef,
    });
  }
}

async function handlePaymentSucceeded(subscriptionRefVal: string | null, periodEndIso: string | null) {
  if (!subscriptionRefVal || !periodEndIso) return;
  const env = await getEnvAsync();

  // Update whichever subscription table owns this billing_subscription_ref.
  // A successful payment bumps the period end + flips a paying row to active.
  //
  // Exclude `cancelled` (a catchup/late charge must not resurrect a cancelled
  // sub) AND `trialing`: Paddle fires transaction.completed for the $0 trial
  // setup, which must NOT activate a trial — the `subscription.*` events own
  // the status (a trial converts via subscription.activated/updated). Without
  // this, a trialing coach is wrongly shown as active (2026-06-16 incident).
  await env.DB_CORE
    .prepare(
      `UPDATE coach_subscriptions
       SET status = 'active', current_period_ends_at = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE billing_subscription_ref = ? AND status NOT IN ('cancelled', 'trialing')`,
    )
    .bind(periodEndIso, subscriptionRefVal)
    .run();

  await env.DB_CORE
    .prepare(
      `UPDATE subscriptions
       SET status = 'active', current_period_ends_at = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE billing_subscription_ref = ? AND status NOT IN ('cancelled', 'trialing')`,
    )
    .bind(periodEndIso, subscriptionRefVal)
    .run();

  await invalidateCacheBySubscriptionRef(env, subscriptionRefVal);

  // If this ref is a COACH subscription, the coach flipping back to active
  // (e.g. a past_due recovery) also restores every sponsored client's coverage,
  // so bust their gate caches too — mirrors handlePaymentFailed (contract in
  // lib/coach/sponsorship.ts: a coach-sub status change must bust client gates).
  // For a consumer sub this lookup returns nothing and no-ops.
  const coachRow = await env.DB_CORE
    .prepare("SELECT coach_id FROM coach_subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(subscriptionRefVal)
    .first<{ coach_id: string }>();
  if (coachRow?.coach_id) {
    const { invalidateSponsoredClientGates } = await import("@/lib/coach/sponsorship");
    await invalidateSponsoredClientGates(coachRow.coach_id).catch((err) =>
      log.error("payment_succeeded_sponsor_invalidate_failed", { coachId: coachRow.coach_id, err }),
    );
  }
}

/**
 * Resolve the user_id for whichever subscription table owns this
 * billing_subscription_ref and drop the cached gate row. Two-table lookup
 * because subscription kind isn't passed in to invoice handlers.
 */
async function invalidateCacheBySubscriptionRef(
  env:         Awaited<ReturnType<typeof getEnvAsync>>,
  subscriptionRefVal: string,
): Promise<void> {
  const { invalidateGateCache, invalidateHouseholdGateCaches } = await import("@/lib/subscription");
  const consumerRow = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(subscriptionRefVal)
    .first<{ user_id: string }>();
  // Consumer sub change fans out to household members (owner bundling);
  // coach sub change does not (coach bundling is unrelated to households).
  if (consumerRow?.user_id) await invalidateHouseholdGateCaches(env, consumerRow.user_id);
  const coachRow = await env.DB_CORE
    .prepare("SELECT coach_id FROM coach_subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(subscriptionRefVal)
    .first<{ coach_id: string }>();
  if (coachRow?.coach_id) await invalidateGateCache(env.KV_CACHE, coachRow.coach_id);
}

async function handlePaymentFailed(subscriptionRefVal: string | null, invoiceRef: string | null) {
  if (!subscriptionRefVal) return;
  const env = await getEnvAsync();

  // The failed payment belongs to EITHER a consumer sub or a coach sub — resolve
  // which table owns this ref so a COACH decline actually flips
  // coach_subscriptions to past_due. (Previously only `subscriptions` was
  // touched, so a coach whose card declined matched 0 rows and kept /coach/*
  // access + kept sponsoring clients indefinitely.)
  const consumerRow = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(subscriptionRefVal)
    .first<{ user_id: string }>();

  if (consumerRow?.user_id) {
    await env.DB_CORE
      .prepare(
        `UPDATE subscriptions SET status = 'past_due',
           entitlement_lost_at = COALESCE(entitlement_lost_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE billing_subscription_ref = ?`,
      )
      .bind(subscriptionRefVal)
      .run();

    await invalidateCacheBySubscriptionRef(env, subscriptionRefVal);
    writeMetric(env, "billing.payment.failed", {});
    track(env, "subscription_payment_failed", { userId: consumerRow.user_id });
    await sendPaymentFailedAlerts(env, consumerRow.user_id, invoiceRef, "/app/settings/billing");
    return;
  }

  // Coach subscription decline.
  const coachRow = await env.DB_CORE
    .prepare("SELECT coach_id FROM coach_subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(subscriptionRefVal)
    .first<{ coach_id: string }>();

  if (coachRow?.coach_id) {
    await env.DB_CORE
      .prepare(
        `UPDATE coach_subscriptions SET status = 'past_due',
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE billing_subscription_ref = ?`,
      )
      .bind(subscriptionRefVal)
      .run();

    // Busts the coach's own gate; the coach going past_due also affects every
    // sponsored client's coverage, so bust their gate caches too (contract in
    // lib/coach/sponsorship.ts — a coach-sub status change must bust client gates).
    await invalidateCacheBySubscriptionRef(env, subscriptionRefVal);
    const { invalidateSponsoredClientGates } = await import("@/lib/coach/sponsorship");
    await invalidateSponsoredClientGates(coachRow.coach_id).catch((err) =>
      log.error("payment_failed_sponsor_invalidate_failed", { coachId: coachRow.coach_id, err }),
    );
    writeMetric(env, "billing.payment.failed", {});
    track(env, "subscription_payment_failed", { userId: coachRow.coach_id, coachId: coachRow.coach_id });
    await sendPaymentFailedAlerts(env, coachRow.coach_id, invoiceRef, "/coach/settings/billing");
    return;
  }

  // Unknown ref (already-deleted sub, one-off transaction) — nothing to update.
  writeMetric(env, "billing.payment.failed", {});
}

/** Email (queued for retry) + in-app/push payment-failed alert for a user. */
async function sendPaymentFailedAlerts(
  env:      Awaited<ReturnType<typeof getEnvAsync>>,
  userId:   string,
  invoiceRef: string | null,
  actionUrl: string,
): Promise<void> {
  // Routed through EMAIL_QUEUE so a transient Resend outage doesn't
  // permanently lose dunning mail — the queue retries up to max_retries.
  await env.EMAIL_QUEUE.send({ type: "payment_failed", userId }).catch((err) =>
    log.error("payment_failed_email_enqueue_failed", { userId, err }),
  );

  // In-app bell + WebSocket + native push (notify() fans out to all three).
  // Deduped per invoice so retry deliveries don't re-alert.
  await notify({
    userId,
    type:     "subscription_payment_failed",
    dedupeId: `payment-failed-${invoiceRef}`,
    title:    "Payment failed",
    body:     "We couldn't process your subscription payment. Update your payment method to keep your account active.",
    actionUrl,
  }).catch((err) => log.error("payment_failed_notify_failed", { err }));
}

async function handleSubscriptionDeleted(c: CanonicalSubscriptionData) {
  const env = await getEnvAsync();

  // Use the PADDLE-authoritative cancellation time (the event's occurred_at,
  // carried on c.cancelledAt) rather than processing time — otherwise a webhook
  // replay would rewrite cancelled_at to the replay moment.
  const cancelledAt = c.cancelledAt ?? new Date().toISOString();

  // Coach-side cancellation — coach loses /coach/* access; clients untouched.
  if (c.productKind === "coach") {
    await env.DB_CORE
      .prepare(
        `UPDATE coach_subscriptions
         SET status = 'cancelled', cancelled_at = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE billing_subscription_ref = ?`,
      )
      .bind(cancelledAt, c.subscriptionRef)
      .run();
    await invalidateCacheBySubscriptionRef(env, c.subscriptionRef);
    const coachRow = await env.DB_CORE
      .prepare("SELECT coach_id, plan FROM coach_subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
      .bind(c.subscriptionRef)
      .first<{ coach_id: string; plan: string | null }>();
    if (coachRow?.coach_id) {
      track(env, "subscription_cancelled", {
        userId:   coachRow.coach_id,
        coachId:  coachRow.coach_id,
        planTier: coachRow.plan ?? "",
      });
      await endCoachClientRelationships(coachRow.coach_id);
      // Sponsored seats lapse with the coach subscription — each client gets
      // the 14-day grace window, then routes to /app/sponsorship-ended.
      const { lapseSponsorshipsForCoach } = await import("@/lib/coach/sponsorship");
      await lapseSponsorshipsForCoach(coachRow.coach_id).catch((err) =>
        log.error("sponsorship_lapse_failed", { coachId: coachRow.coach_id, err }),
      );
    }
    return;
  }

  // Same unclassified-price guard as handleSubscriptionUpsert. Without it an
  // unclassifiable event (price env unset/rotated) falls into the consumer
  // branch below, where the customer-ref FALLBACK lookup could mark the same
  // customer's personal consumer row cancelled for what was actually a coach
  // event — a coach commonly holds both under one Paddle customer. Drop +
  // alert instead of guessing which table the ref belongs to.
  if (c.productKind !== "consumer") {
    log.error("unclassified_subscription_price", {
      subscriptionRef: c.subscriptionRef,
      priceRef:        c.priceRef,
      status:          c.status,
      event:           "subscription_deleted",
      fingerprint: ["billing", "unclassified_subscription_price"],
    });
    return;
  }

  // Pin current_period_ends_at to the access cutoff. gateForApp grants a
  // `cancelled` user access until current_period_ends_at; on an IMMEDIATE cancel
  // Paddle nulls the billing period (c.currentPeriodEndsAt = null), so fall back
  // to the cancellation time → access ends now instead of lingering at a stale
  // future period-end. A clean cancel-at-period-end fires at period end, so the
  // value is ~now either way.
  const accessCutoff = c.currentPeriodEndsAt ?? cancelledAt;
  await env.DB_CORE
    .prepare(
      `UPDATE subscriptions
       SET status = 'cancelled', cancelled_at = ?,
           current_period_ends_at = ?,
           entitlement_lost_at = COALESCE(entitlement_lost_at, ?),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE billing_subscription_ref = ?`,
    )
    .bind(cancelledAt, accessCutoff, cancelledAt, c.subscriptionRef)
    .run();

  await invalidateCacheBySubscriptionRef(env, c.subscriptionRef);

  let subRow = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
    .bind(c.subscriptionRef)
    .first<{ user_id: string }>();

  // Fallback: if the event arrived before subscription.created was processed
  // (out-of-order delivery), the ref lookup above returns null. Try resolving
  // by customer ref instead so the cancellation lifecycle still fires.
  if (!subRow?.user_id && c.customerRef) {
    subRow = await env.DB_CORE
      .prepare("SELECT user_id FROM subscriptions WHERE billing_customer_ref = ? LIMIT 1")
      .bind(c.customerRef)
      .first<{ user_id: string }>();
    if (!subRow?.user_id) {
      log.warn("subscription_deleted_row_not_found", {
        subscriptionRef: c.subscriptionRef,
        customerRef: c.customerRef,
      });
      return;
    }
  }

  if (subRow?.user_id) {
    track(env, "subscription_cancelled", { userId: subRow.user_id });

    // Bundled-access guard: when this personal sub's cancellation leaves the
    // user still entitled to /app/* through ANOTHER coverage source — chiefly
    // the coach-plan supersede (supersedeConsumerSubForCoach cancels the
    // coach's now-redundant personal sub while their coach plan bundles the
    // app), but equally a household member riding the owner's sub or a
    // coach-sponsored seat, or the founder-admin override inside
    // isEntitledToApp (2026-07-07; the 2026-07-06 incident revoked all four
    // of the founder's live banks here) — the account is NOT churning.
    // Severing their bank connections, stamping budget_setup.cancelled_at,
    // and emailing "your
    // subscription was cancelled" would tear down an account that keeps full
    // access — and nothing would ever un-stamp the budget, because the
    // reactivation lifecycle only runs on a consumer-sub cancelled→active
    // transition that never comes for a bundled user. The `subscriptions` row
    // itself was already marked cancelled above (the webhook stays the single
    // writer); only the churn side effects are skipped. ownSub is passed as
    // null so the just-cancelled sub itself can never satisfy the check —
    // only the OTHER coverage sources count. An error here propagates so the
    // event is marked failed and retried (the whole handler is idempotent).
    const { isEntitledToApp } = await import("@/lib/billing/entitlement");
    if (await isEntitledToApp(env, subRow.user_id, null)) {
      log.info("subscription_cancelled_still_entitled", { userId: subRow.user_id });
      return;
    }

    // Revoke all Plaid Items — stop paying Plaid per-Item for a cancelled
    // customer. Local rows stay; only the bank connection is severed.
    const { revokeAllUserPlaidItems } = await import("@/lib/plaid/revoke");
    await revokeAllUserPlaidItems(subRow.user_id, "subscription_cancelled")
      .catch((err) => {
        log.error("plaid_revocation_failed", { err });
      });

    // Cancellation lifecycle (Gap 5): stamp budget_setup.cancelled_at (data
    // preserved, never deleted), snapshot the method for /app/reactivate,
    // soft-pause the coach connection, notify coach + household members.
    // The day-1/7/30 re-engagement emails come from the daily winback cron.
    const { applyCancellationLifecycle } = await import("@/lib/billing/cancellation-lifecycle");
    await applyCancellationLifecycle(env, subRow.user_id);

    // Queued so a Resend outage doesn't permanently lose the cancellation notice.
    await env.EMAIL_QUEUE.send({ type: "subscription_cancelled", userId: subRow.user_id }).catch((err) =>
      log.error("subscription_cancelled_email_enqueue_failed", { userId: subRow.user_id, err }),
    );
  }
}

/**
 * Coach subscription actually ended (period end reached) — sever the
 * coaching relationships and notify the affected clients.
 *
 *   • coach_connections (pending + active) → 'removed'. This is what revokes
 *     the coach's read access to client data AND the clients' access to the
 *     coaching surfaces — every coach query path requires an active row.
 *   • Pending client_invitations → 'revoked' so an in-flight invite link
 *     can't mint a connection to a cancelled coach.
 *   • One notification email per active client via EMAIL_QUEUE (never sent
 *     inline; never includes the coach's cancellation reason).
 *
 * Session notes are intentionally untouched here — they're retained for 90
 * days post-cancellation and then archived to R2 by the daily cron, so a coach
 * who resubscribes inside that window picks up where they left off.
 *
 * Idempotent: a webhook replay finds no pending/active connections and
 * queues nothing.
 */
async function endCoachClientRelationships(coachId: string): Promise<void> {
  const env = await getEnvAsync();

  const { results: clients } = await env.DB_CORE
    .prepare(
      `SELECT customer_id, status FROM coach_connections
       WHERE coach_id = ? AND status IN ('pending','active')`,
    )
    .bind(coachId)
    .all<{ customer_id: string; status: string }>();

  await env.DB_CORE
    .prepare(
      `UPDATE coach_connections
       SET status = 'removed', removed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE coach_id = ? AND status IN ('pending','active')`,
    )
    .bind(coachId)
    .run();

  await env.DB_SESSIONS
    .prepare(
      `UPDATE client_invitations SET status = 'revoked'
       WHERE coach_id = ? AND status = 'pending'`,
    )
    .bind(coachId)
    .run();

  const activeClients = (clients ?? []).filter((c) => c.status === "active");
  if (activeClients.length === 0) return;

  const nameRow = await env.DB_CORE
    .prepare(
      `SELECT cp.display_name, p.full_name
       FROM coach_profiles cp JOIN profiles p ON p.id = cp.id
       WHERE cp.id = ? LIMIT 1`,
    )
    .bind(coachId)
    .first<{ display_name: string | null; full_name: string | null }>();
  const coachName = nameRow?.display_name ?? nameRow?.full_name ?? "Your coach";

  await Promise.all(
    activeClients.map((c) =>
      env.EMAIL_QUEUE.send({
        type:      "coach_cancelled_client_notice",
        userId:    c.customer_id,
        coachName,
      }).catch((err) =>
        log.error("client_notice_enqueue_failed", { coachId, clientId: c.customer_id, err }),
      ),
    ),
  );

  void writeAuditLog(null, {
    userId:       coachId,
    action:       "coach.subscription.cancelled",
    resourceType: "subscription",
    resourceId:   coachId,
    success:      true,
    metadata:     { clientsNotified: activeClients.length },
  });
}

async function handleTrialWillEnd(customerRef: string, trialEndsAt: string | null) {
  const userId = await userIdForCustomer(customerRef);
  if (!userId) return;

  const env = await getEnvAsync();
  const tz = (
    await env.DB_CORE
      .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ preferred_timezone: string | null }>()
  )?.preferred_timezone ?? "UTC";
  // Queued so a Resend outage doesn't permanently lose the trial-end notice.
  // timezone is carried through the payload because the consumer can't re-derive it.
  await env.EMAIL_QUEUE.send({ type: "trial_ending", userId, trialEndsAt: trialEndsAt ?? null, timezone: tz }).catch((err) =>
    log.error("trial_ending_email_enqueue_failed", { userId, err }),
  );
}

// ── Coach plan supersedes the coach's own personal consumer sub ─────────────
// When a coach's coach plan becomes PAID `active`, their coach plan bundles the
// consumer app (gateForApp grants /app off the coach sub alone). A pre-existing
// personal consumer subscription is now pure duplication, so refund its unused
// remainder and cancel it. The resulting Paddle `subscription.canceled` webhook
// flows back through handleSubscriptionDeleted and marks the `subscriptions` row
// cancelled — we never hand-edit that row here (webhook stays the single writer).
// Idempotent + best-effort: called inside a try/catch by the caller; every
// processor step is itself idempotent so a webhook retry re-running this is safe.
// Both processor steps (refund, cancel) are guarded INDIVIDUALLY so a partial
// failure (e.g. refund succeeded, cancel threw) still notifies the coach, queues
// the email, and writes the audit row — the notification/audit reflect what
// actually happened, and the cancel failure raises a distinct Sentry alert for
// manual reconciliation (money moved but the sub may still be live at Paddle).
async function supersedeConsumerSubForCoach(coachId: string): Promise<void> {
  const env = await getEnvAsync();

  // The coach's OWN active consumer sub (user_id === coachId). Skip rows already
  // cancelled or with no processor ref (a legacy_free/manual row has nothing to
  // cancel). status='trialing' is included: an unpaid trial has no charge, so the
  // refund no-ops and we just cancel the redundant trial.
  const consumerSub = await env.DB_CORE
    .prepare(
      `SELECT billing_subscription_ref
         FROM subscriptions
        WHERE user_id = ?
          AND status IN ('active', 'trialing', 'past_due')
          AND billing_subscription_ref IS NOT NULL
        LIMIT 1`,
    )
    .bind(coachId)
    .first<{ billing_subscription_ref: string }>();
  if (!consumerSub?.billing_subscription_ref) return; // no personal sub to supersede

  const ref = consumerSub.billing_subscription_ref;
  const provider = getBillingProvider();

  // Refund the unused remainder FIRST (needs the sub still live + its charge),
  // THEN cancel. A refund failure must be visible — we log and still cancel, but
  // record refundedCents=0 so the email/audit reflect that no money moved.
  let refundedCents = 0;
  try {
    const refund = await provider.refundProratedRemainder(ref);
    refundedCents = refund?.refundedCents ?? 0;
  } catch (err) {
    log.error("supersede_refund_failed", { coachId, ref, err });
  }

  // The cancel is guarded SEPARATELY from the refund. If the refund succeeded
  // and cancelImmediately then threw, letting the error unwind to the caller's
  // .catch would skip the notify/email/audit below — money moved with no
  // user-visible trace, no audit row, and NO retry (the webhook still returns
  // 200 and the event is marked processed). Instead: log distinctly with the
  // thrown err (→ Sentry Issue: "money moved but the personal sub may still be
  // live at Paddle") for manual reconciliation in the dashboard, and let the
  // notification/audit below reflect the partial state.
  let cancelSucceeded = true;
  try {
    await provider.cancelImmediately(ref); // idempotent; throws only on a real error
  } catch (err) {
    cancelSucceeded = false;
    log.error("supersede_cancel_failed", {
      coachId, ref, refundedCents, err,
      // Stable Issue grouping: every occurrence is the same operational problem
      // (refund may have been issued while the sub is still live) regardless of
      // which Paddle error surfaced.
      fingerprint: ["billing", "supersede_cancel_failed"],
    });
  }

  // Tell the coach (in-app + native push). Always-on notification type — this is
  // a billing action (money moved / a sub ended), not an opt-out alert.
  //
  // Paddle refunds are created pending its approval (sandbox auto-approves;
  // live is reviewed), so the money is not back yet — say "on its way", not
  // "refunded", to stay truthful about async settlement. When the cancel
  // failed, the copy must NOT claim the personal sub was cancelled.
  const refundLine = `A $${(refundedCents / 100).toFixed(2)} refund for the unused time is on its way.`;
  await notify({
    userId:   coachId,
    type:     "subscription_superseded",
    // Distinct dedupe key per outcome so a later successful re-run still
    // notifies (the failure notice must not swallow the success notice).
    dedupeId: cancelSucceeded ? `sub-superseded-${ref}` : `sub-supersede-cancel-failed-${ref}`,
    title:    "Your coaching plan now includes the app",
    body: cancelSucceeded
      ? (refundedCents > 0
          ? `We cancelled your separate personal subscription. ${refundLine}`
          : `We cancelled your separate personal subscription so you're not billed twice.`)
      : (refundedCents > 0
          ? `${refundLine} We couldn't cancel your separate personal subscription automatically — we're looking into it, and you can also cancel it yourself from billing settings.`
          : `We couldn't cancel your separate personal subscription automatically — we're looking into it, and you can also cancel it yourself from billing settings so you're not billed twice.`),
    actionUrl: "/app/settings/billing",
  }).catch((err) => log.error("supersede_notify_failed", { coachId, err }));

  // Email (queued so a Resend outage doesn't lose it; recipient resolved at
  // send). cancelSucceeded drives the template variant — on a cancel failure
  // the email must not claim the personal sub was cancelled.
  await env.EMAIL_QUEUE.send({ type: "subscription_superseded", userId: coachId, refundedCents, cancelSucceeded }).catch((err) =>
    log.error("supersede_email_enqueue_failed", { coachId, err }),
  );

  void writeAuditLog(null, {
    userId:       coachId,
    action:       "subscription.superseded_by_coach_plan",
    resourceType: "subscription",
    resourceId:   ref,
    success:      cancelSucceeded,
    metadata:     { refundedCents, cancelSucceeded },
  });
  writeMetric(env, "billing.subscription.superseded", {
    label1: refundedCents > 0 ? "refunded" : "no_refund",
    label2: cancelSucceeded ? "cancelled" : "cancel_failed",
  });
}

// ── Coach subscription upsert ───────────────────────────────────────────────

async function upsertCoachSubscription(c: CanonicalSubscriptionData, isCreated: boolean): Promise<void> {
  const env = await getEnvAsync();
  const coachPlan = c.plan;
  if (!coachPlan) {
    log.error("coach_price_id_unknown", { priceId: c.priceRef });
    return;
  }

  const customerId = c.customerRef;
  // Resolve coach user id + prior cancel state: existing row by customer,
  // else metadata.coach_id.
  const existing = await env.DB_CORE
    .prepare("SELECT coach_id, plan, status, cancel_at_period_end FROM coach_subscriptions WHERE billing_customer_ref = ? LIMIT 1")
    .bind(customerId)
    .first<{ coach_id: string; plan: string | null; status: string | null; cancel_at_period_end: number | null }>();

  const coachId: string | null = existing?.coach_id ?? c.metadata.coach_id ?? null;
  if (!coachId) {
    log.error("cannot_resolve_coach_id", { customerId });
    return;
  }

  const status        = c.status;
  const periodEndIso  = c.currentPeriodEndsAt;
  const trialEnd      = c.trialEndsAt;
  const cancelledAt   = c.cancelledAt;
  const limit         = clientLimitForPlan(coachPlan as Parameters<typeof clientLimitForPlan>[0]);

  const cancelAtPeriodEnd = c.cancelAtPeriodEnd ? 1 : 0;
  const cancelAt          = c.cancelAt;
  const wasScheduledToCancel = (existing?.cancel_at_period_end ?? 0) === 1;
  const newlyScheduledCancel = cancelAtPeriodEnd === 1 && !wasScheduledToCancel;

  await env.DB_CORE
    .prepare(
      `INSERT INTO coach_subscriptions
         (id, coach_id, billing_customer_ref, billing_subscription_ref, plan, status,
          client_limit, covers_client_subscriptions, trial_ends_at,
          current_period_ends_at, cancelled_at, cancel_at_period_end, cancel_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
       ON CONFLICT(coach_id) DO UPDATE SET
         billing_customer_ref     = excluded.billing_customer_ref,
         billing_subscription_ref = excluded.billing_subscription_ref,
         plan                   = excluded.plan,
         status                 = excluded.status,
         client_limit           = excluded.client_limit,
         trial_ends_at          = excluded.trial_ends_at,
         current_period_ends_at = excluded.current_period_ends_at,
         cancelled_at           = excluded.cancelled_at,
         cancel_at_period_end   = excluded.cancel_at_period_end,
         cancel_at              = excluded.cancel_at,
         updated_at             = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      crypto.randomUUID(),
      coachId,
      customerId,
      c.subscriptionRef,
      coachPlan,
      status,
      limit,
      trialEnd,
      periodEndIso,
      cancelledAt,
      cancelAtPeriodEnd,
      cancelAt,
    )
    .run();
  const { invalidateGateCache } = await import("@/lib/subscription");
  await invalidateGateCache(env.KV_CACHE, coachId);
  // A coach-sub status flip also flips their sponsored clients' coverage —
  // bust those clients' gate caches so the change lands within one request.
  const { invalidateSponsoredClientGates } = await import("@/lib/coach/sponsorship");
  await invalidateSponsoredClientGates(coachId).catch((err) =>
    log.error("[paddle-webhook] invalidateSponsoredClientGates failed", { coachId, err }),
  );

  // Coach plan bundles the consumer app (gateForApp grants /app access off an
  // active coach sub alone), so once this coach sub reaches PAID `active` the
  // coach's own personal consumer subscription is pure duplication — cancel it
  // and refund its unused remainder. Fire only on the TRANSITION into active
  // (fresh activation, or trial/past_due → active) so renewals don't re-run it;
  // a still-trialing coach sub does NOT supersede (they'd have neither if the
  // trial is abandoned). Best-effort: a failure here never fails the webhook.
  const becameActive = status === "active" && existing?.status !== "active";
  if (becameActive) {
    await supersedeConsumerSubForCoach(coachId).catch((err) =>
      log.error("supersede_consumer_sub_failed", { coachId, err }),
    );
  }

  // Coach-referral reward (B2B twin of the consumer arm in
  // handleSubscriptionUpsert): the referred coach's sub turning PAID active
  // is the qualification moment — never trial start (a trialing coach sub
  // arrives with status 'trialing' and skips this). Idempotent inside — only
  // a `pending` coach_referrals row transitions (claim-first), so renewals/
  // updates and duplicate deliveries re-entering here are no-ops. Never
  // throws; the webhook stays the sole writer of coach_subscriptions (the
  // reward is provider-side discount state + coach_referrals bookkeeping).
  if (status === "active") {
    const { grantCoachReferralRewardIfEligible, applyDeferredCoachReferrerRewards } = await import("@/lib/coach/referrals");
    await grantCoachReferralRewardIfEligible(env, coachId);
    // Deferred referrer rewards (0136) — coach twin of the consumer hook:
    // apply this coach's oldest queued reward once they hold a paid sub with
    // a free discount slot. After the grant, same reasoning.
    await applyDeferredCoachReferrerRewards(env, coachId);
  }

  if (isCreated) {
    track(env, "subscription_started", { userId: coachId, coachId, planTier: coachPlan });
    if (status === "trialing") track(env, "trial_started", { userId: coachId, coachId, planTier: coachPlan });
  } else if (existing?.plan && existing.plan !== coachPlan) {
    const rank: Record<string, number> = { starter: 1, growth: 2, pro: 3 };
    track(
      env,
      (rank[coachPlan] ?? 0) > (rank[existing.plan] ?? 0) ? "subscription_upgraded" : "subscription_downgraded",
      { userId: coachId, coachId, planTier: coachPlan, metadata: { from: existing.plan } },
    );
    // A plan change shifts the included sponsored-seat allotment, so the billed
    // overage quantity must follow. Re-sync now (reads the just-written new
    // plan) instead of waiting up to a day for the reconcile-seats cron — a
    // downgrade that pushes seats into overage starts billing immediately, an
    // upgrade credits the freed seats. Best-effort: a failure here is caught by
    // the daily cron. Decrease path (no chargeNow) — rides the next invoice.
    const { syncSeatOverage } = await import("@/lib/coach/sponsorship");
    await syncSeatOverage(coachId).catch((err) =>
      log.error("seat_resync_on_plan_change_failed", { coachId, err }));
  }

  if (newlyScheduledCancel) {
    await notifyAdminOfScheduledCancel({
      kind:        "coach",
      endsAtIso:   cancelAt ?? periodEndIso,
      subscriptionRefVal: c.subscriptionRef,
    });
  }

  // Keep coach_profiles.client_limit in lockstep.
  await env.DB_CORE
    .prepare(
      `UPDATE coach_profiles SET client_limit = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(limit, coachId)
    .run();
}

// ── Dedupe + audit via webhook_events (compound-audit) ──────────────────────
// Record on receipt (status='received') so every inbound event is visible in
// the audit table regardless of whether the handler succeeds or fails. This
// mirrors the Plaid webhook pattern — the Plaid handler calls recordWebhookEvent
// immediately after signature verification, then markEventProcessed on success
// or markEventFailed in the catch block. Previously, recordProcessed was only
// called after successful handling, so any thrown handler error left the event
// with no trace in the table.

// ── Route handler ───────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const provider = getBillingProvider();

  let evt: CanonicalBillingEvent;
  try {
    evt = await provider.parseWebhook(rawBody, req.headers);
  } catch (err) {
    log.error("signature_verification_failed", { err });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // Record immediately on receipt — every inbound event gets a row in
  // webhook_events regardless of whether the handler succeeds or fails.
  // This is the same pattern as the Plaid webhook handler. The eventId
  // is the Paddle event_id, which is the natural idempotency key.
  let webhookRowId: string;
  try {
    const record = await recordWebhookEvent({
      source:      provider.id,
      payloadHash: evt.eventId,
      webhookType: evt.eventType,
      rawPayload:  rawBody,
    });
    if (record.isDuplicate) {
      const priorStatus = record.existingStatus;
      // Only a successfully-handled (`processed`) or in-flight (`processing`)
      // prior delivery is a true duplicate. A row stuck at `failed` (handler
      // threw → markEventFailed) or `received` (a prior attempt died before
      // reaching processed/failed) must be REPROCESSED on Paddle's retry —
      // short-circuiting on isDuplicate alone made a transient handler error
      // permanent. Handlers are idempotent by contract (upsert by customer/
      // subscription ref), so a re-run is safe; losing the event is not.
      if (priorStatus === "processed" || priorStatus === "processing") {
        const env = await getEnvAsync().catch(() => null);
        if (env) writeMetric(env, "billing.webhook.duplicate", { label1: evt.eventType });
        return NextResponse.json({ received: true, duplicate: true });
      }
      if (priorStatus === "dead_letter") {
        // An operator explicitly gave up on this event. Acknowledge (200) so
        // Paddle stops retrying, but alert distinctly (the synthetic err makes
        // it a Sentry Issue) rather than silently reprocessing forever.
        log.error("webhook_event_dead_letter_retry", {
          eventId:      evt.eventId,
          eventType:    evt.eventType,
          webhookRowId: record.eventId,
          err: new Error(`Paddle retried dead-lettered billing event ${evt.eventId} (${evt.eventType})`),
          fingerprint: ["billing", "webhook_event_dead_letter_retry"],
        });
        const env = await getEnvAsync().catch(() => null);
        if (env) writeMetric(env, "billing.webhook.duplicate", { label1: evt.eventType, label2: "dead_letter" });
        return NextResponse.json({ received: true, duplicate: true });
      }
      // `failed` / `received` → fall through and re-run the handler against the
      // EXISTING row so markEventProcessed / markEventFailed update it in place.
      webhookRowId = record.eventId;
      log.warn("webhook_event_reprocessing", { eventId: evt.eventId, eventType: evt.eventType, priorStatus });
      const env = await getEnvAsync().catch(() => null);
      if (env) writeMetric(env, "billing.webhook.reprocessed", { label1: evt.eventType, label2: priorStatus ?? "unknown" });
    } else {
      webhookRowId = record.eventId;
    }
  } catch (err) {
    // The audit insert failed — surface as 500 so Paddle retries.
    log.error("webhook_record_insert_failed", { eventId: evt.eventId, err });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }

  // Order: HANDLE → MARK_PROCESSED → MIRROR.
  //   • markEventProcessed is called only after the handler completes so that
  //     a replayed event (same eventId → duplicate row marked `processed` →
  //     early return) doesn't re-apply state that was never committed — and so
  //     a `failed` row stays reprocessable until a retry actually succeeds.
  //   • Mirror last — purely an observer; its failure must not undo state.
  try {
    switch (evt.kind) {
      case "subscription_upsert":
        await handleSubscriptionUpsert(evt.subscription, evt.created);
        break;
      case "subscription_deleted":
        await handleSubscriptionDeleted(evt.subscription);
        break;
      case "payment_succeeded": {
        await handlePaymentSucceeded(evt.subscriptionRef, evt.currentPeriodEndsAt);
        if (evt.isRenewalCycle && evt.subscriptionRef) {
          const env = await getEnvAsync();
          // Try consumer sub first; if null, fall back to coach_subscriptions.
          // Queued so a Resend outage doesn't lose the renewal receipt.
          const subRow = await env.DB_CORE
            .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
            .bind(evt.subscriptionRef)
            .first<{ user_id: string }>();
          if (subRow?.user_id) {
            await env.EMAIL_QUEUE.send({ type: "subscription_renewed", userId: subRow.user_id }).catch((err) =>
              log.error("renewed_email_enqueue_failed", { userId: subRow.user_id, err }),
            );
          } else {
            // Coach renewal — record is in coach_subscriptions, not subscriptions.
            const coachSubRow = await env.DB_CORE
              .prepare("SELECT coach_id FROM coach_subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
              .bind(evt.subscriptionRef)
              .first<{ coach_id: string }>();
            if (coachSubRow?.coach_id) {
              await env.EMAIL_QUEUE.send({ type: "subscription_renewed", userId: coachSubRow.coach_id }).catch((err) =>
                log.error("coach_renewed_email_enqueue_failed", { userId: coachSubRow.coach_id, err }),
              );
            }
          }
        }
        break;
      }
      case "payment_failed":
        await handlePaymentFailed(evt.subscriptionRef, evt.invoiceRef);
        break;
      case "trial_will_end":
        await handleTrialWillEnd(evt.customerRef, evt.trialEndsAt);
        break;
      case "refund_rejected":
        // Passive operational alert only (no state change). error-level → Sentry
        // Issue so a rejected supersede refund is noticed and handled manually in
        // the Paddle dashboard; we deliberately do NOT reconcile adjustment status
        // (v1 non-goal). The sub is already cancelled either way — the coach keeps
        // access via the coach bundle; only the refund needs a human.
        log.error("paddle_refund_rejected", {
          adjustmentRef:   evt.adjustmentRef,
          transactionRef:  evt.transactionRef,
          subscriptionRef: evt.subscriptionRef,
        });
        break;
      case "unhandled":
        break;
    }

    await markEventProcessed(webhookRowId);

    // Metric: one data point per processed event type.
    {
      const mEnv = await getEnvAsync().catch(() => null);
      if (mEnv) writeMetric(mEnv, "billing.webhook.processed", { label1: evt.eventType });
    }

    // Mirror to the Cloudflare Queue last — purely an observer. A queue send
    // failure here must not undo the state changes already applied + recorded
    // above, hence best-effort + caught.
    try {
      const env = await getEnvAsync();
      await env.BILLING_QUEUE.send({
        eventId:    evt.eventId,
        eventType:  evt.eventType,
        rawPayload: evt.rawBody,
        receivedAt: new Date().toISOString(),
      });
    } catch (err) {
      log.error("queue_mirror_failed", { eventId: evt.eventId, eventType: evt.eventType, err });
    }

    void writeAuditLog(req, {
      userId:       null,
      action:       "subscription.updated",
      resourceType: "subscription",
      resourceId:   evt.eventId,
      success:      true,
      metadata:     { event_type: evt.eventType },
    });

    return NextResponse.json({ received: true });
  } catch (err) {
    log.error("handler_error", { eventId: evt.eventId, eventType: evt.eventType, err });
    void markEventFailed(webhookRowId, err instanceof Error ? err.message : String(err)).catch(() => {});
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
