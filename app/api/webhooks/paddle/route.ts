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
 * Idempotency: the event id is unique. We record processed events in
 * `webhook_events` (compound-audit) so any retry is a no-op.
 *
 * NOTE: the handler is processor-neutral and driven by whichever provider
 * `getBillingProvider()` resolves (Paddle today). The `subscriptions` /
 * `coach_subscriptions` ref columns are still named `billing_customer_ref` /
 * `billing_subscription_ref` — they are opaque provider refs (now Paddle ids),
 * deliberately not renamed to avoid a six-DB migration.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import {
  getBillingProvider,
  type CanonicalBillingEvent,
  type CanonicalSubscriptionData,
} from "@/lib/billing";
import { clientLimitForPlan } from "@/lib/coach/billing";
import { writeAuditLog } from "@/lib/audit";
import {
  sendTrialEndingEmail,
  sendPaymentFailedEmail,
  sendSubscriptionCancelledEmail,
  sendSubscriptionRenewedEmail,
} from "@/lib/email";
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
  const env   = await getEnvAsync();
  const admin = createAdminClient();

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
    await sendPaymentFailedAlerts(admin, consumerRow.user_id, invoiceRef, "/app/settings/billing");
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
    await sendPaymentFailedAlerts(admin, coachRow.coach_id, invoiceRef, "/coach/settings/billing");
    return;
  }

  // Unknown ref (already-deleted sub, one-off transaction) — nothing to update.
  writeMetric(env, "billing.payment.failed", {});
}

/** Email + in-app/push payment-failed alert for a user, deduped per invoice. */
async function sendPaymentFailedAlerts(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  invoiceRef: string | null,
  actionUrl: string,
): Promise<void> {
  const { data: userRes } = await admin.auth.admin.getUserById(userId);
  const email = userRes?.user?.email;
  if (email) void sendPaymentFailedEmail(email).catch((err) => log.error("payment_failed_email_failed", { err }));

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
  const env   = await getEnvAsync();
  const admin = createAdminClient();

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

    const { data: userRes } = await admin.auth.admin.getUserById(subRow.user_id);
    const email = userRes?.user?.email;
    if (email) void sendSubscriptionCancelledEmail(email).catch((err) => log.error("cancelled_email_failed", { err }));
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

  for (const c of activeClients) {
    try {
      await env.EMAIL_QUEUE.send({
        type:      "coach_cancelled_client_notice",
        userId:    c.customer_id,
        coachName,
      });
    } catch (err) {
      log.error("client_notice_enqueue_failed", { coachId, clientId: c.customer_id, err });
    }
  }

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
  const admin  = createAdminClient();
  const userId = await userIdForCustomer(customerRef);
  if (!userId) return;
  const { data: userRes } = await admin.auth.admin.getUserById(userId);
  const email = userRes?.user?.email;
  if (!email) return;

  const env = await getEnvAsync();
  const tz = (
    await env.DB_CORE
      .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ preferred_timezone: string | null }>()
  )?.preferred_timezone ?? "UTC";
  void sendTrialEndingEmail(email, trialEndsAt, tz).catch((err) => log.error("trial_ending_email_failed", { err }));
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
    .prepare("SELECT coach_id, plan, cancel_at_period_end FROM coach_subscriptions WHERE billing_customer_ref = ? LIMIT 1")
    .bind(customerId)
    .first<{ coach_id: string; plan: string | null; cancel_at_period_end: number | null }>();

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
      const env = await getEnvAsync().catch(() => null);
      if (env) writeMetric(env, "billing.webhook.duplicate", { label1: evt.eventType });
      return NextResponse.json({ received: true, duplicate: true });
    }
    webhookRowId = record.eventId;
  } catch (err) {
    // The audit insert failed — surface as 500 so Paddle retries.
    log.error("webhook_record_insert_failed", { eventId: evt.eventId, err });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }

  // Order: HANDLE → MARK_PROCESSED → MIRROR.
  //   • markEventProcessed is called only after the handler completes so that
  //     a replayed event (same eventId → duplicate row → early return) doesn't
  //     re-apply state that was never committed.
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
          const env   = await getEnvAsync();
          const admin = createAdminClient();
          // Try consumer sub first; if null, fall back to coach_subscriptions.
          const subRow = await env.DB_CORE
            .prepare("SELECT user_id FROM subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
            .bind(evt.subscriptionRef)
            .first<{ user_id: string }>();
          if (subRow?.user_id) {
            const { data: u } = await admin.auth.admin.getUserById(subRow.user_id);
            const email = u?.user?.email;
            if (email) void sendSubscriptionRenewedEmail(email).catch((err) => log.error("renewed_email_failed", { err }));
          } else {
            // Coach renewal — record is in coach_subscriptions, not subscriptions.
            const coachSubRow = await env.DB_CORE
              .prepare("SELECT coach_id FROM coach_subscriptions WHERE billing_subscription_ref = ? LIMIT 1")
              .bind(evt.subscriptionRef)
              .first<{ coach_id: string }>();
            if (coachSubRow?.coach_id) {
              const { data: u } = await admin.auth.admin.getUserById(coachSubRow.coach_id);
              const email = u?.user?.email;
              if (email) void sendSubscriptionRenewedEmail(email).catch((err) => log.error("coach_renewed_email_failed", { err }));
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
