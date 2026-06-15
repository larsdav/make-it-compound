/**
 * POST /api/webhooks/stripe
 *
 * Stripe webhook handler — D1 edition.
 *
 *   1. Read the raw body BEFORE parsing — Stripe signs the bytes.
 *   2. Verify signature using STRIPE_WEBHOOK_SECRET; reject 400 on failure.
 *   3. Dedupe by Stripe event.id (Stripe replays on connection error).
 *   4. Dispatch to a handler per event type — each handler is idempotent
 *      because we upsert by stripe_customer_id / stripe_subscription_id.
 *   5. Audit-log every successful event.
 *
 * Idempotency: Stripe event.id is unique. We record processed events in
 * `webhook_events` (compound-audit) so any retry is a no-op.
 */

import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/auth/admin";
import { getEnvAsync } from "@/lib/cf-context";
import { verifyStripeSignature, planForPriceId, subscriptionKindForPriceId } from "@/lib/stripe";
import { coachPlanForPriceId, clientLimitForPlan } from "@/lib/coach/billing";
import { writeAuditLog } from "@/lib/audit";
import {
  sendTrialEndingEmail,
  sendPaymentFailedEmail,
  sendSubscriptionCancelledEmail,
  sendSubscriptionRenewedEmail,
} from "@/lib/email";
import type { SubscriptionStatus } from "@/lib/types/db";
import { notify } from "@/lib/notifications";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { track } from "@/lib/analytics/track";

const log = logger.child({ module: "api.webhooks.stripe" });

/**
 * In-app churn alert for the platform admin when a customer (or coach)
 * schedules a cancel-at-period-end. Fires only on the no→yes transition so
 * repeated `customer.subscription.updated` events don't re-notify. Best-
 * effort — a notify failure must never fail the webhook (Stripe would retry
 * the whole envelope and we'd double-apply the canonical state write).
 */
async function notifyAdminOfScheduledCancel(opts: {
  kind:      "consumer" | "coach";
  endsAtIso: string | null;
  stripeSubId: string;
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
      // cancel_at) fires a fresh alert; Stripe retries of the same window don't.
      dedupeId:  `admin_churn:${opts.stripeSubId}:${opts.endsAtIso ?? "period_end"}`,
      metadata:  { kind: opts.kind, stripe_subscription_id: opts.stripeSubId, ends_at: opts.endsAtIso },
    });
  } catch (err) {
    log.error("admin_churn_notify_failed", { err });
  }
}

/**
 * Read `current_period_end` from either the SubscriptionItem (modern SDK)
 * or the Subscription itself (older SDK) — Stripe moved this field across
 * versions and we accept both shapes.
 */
function readPeriodEndSec(sub: Stripe.Subscription): number | null {
  const item = sub.items?.data?.[0] as (Stripe.SubscriptionItem & { current_period_end?: number }) | undefined;
  const fromItem = item?.current_period_end;
  const fromSub  = (sub as Stripe.Subscription & { current_period_end?: number }).current_period_end;
  return fromItem ?? fromSub ?? null;
}

function statusFromStripe(s: Stripe.Subscription.Status): SubscriptionStatus {
  switch (s) {
    case "trialing":           return "trialing";
    case "active":             return "active";
    case "past_due":           return "past_due";
    case "unpaid":             return "past_due";
    case "canceled":           return "cancelled";
    case "incomplete":         return "past_due";
    case "incomplete_expired": return "cancelled";
    case "paused":             return "paused";
    default:                   return "past_due";
  }
}

function primaryPriceId(sub: Stripe.Subscription): string | null {
  const items = sub.items?.data ?? [];
  // A coach subscription may carry a second, quantity-billed item for
  // sponsored-seat overage (STRIPE_COACH_SEAT_PRICE_ID). The PLAN item is
  // the one that classifies as consumer/coach — prefer it over item order.
  for (const item of items) {
    const id = item?.price?.id ?? null;
    if (id && subscriptionKindForPriceId(id) !== "unknown") return id;
  }
  return items[0]?.price?.id ?? null;
}

async function userIdForCustomer(stripeCustomerId: string): Promise<string | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE stripe_customer_id = ? LIMIT 1")
    .bind(stripeCustomerId)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

// ── Event handlers ───────────────────────────────────────────────────────────

async function handleSubscriptionUpsert(sub: Stripe.Subscription, isCreated: boolean) {
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const priceId    = primaryPriceId(sub);
  const kind       = subscriptionKindForPriceId(priceId);

  // Compound for Coaches branch — separate table + lifecycle.
  if (kind === "coach") {
    await upsertCoachSubscription(sub, customerId, priceId, isCreated);
    return;
  }

  const plan   = planForPriceId(priceId) ?? "monthly";
  // A set `pause_collection` (the cancel-flow's pause offer — see
  // /api/stripe/pause) keeps Stripe status `active` while invoicing is
  // voided. Map it to our local `paused` so gateForApp suspends access for
  // the unpaid window; Stripe clears the field at resumes_at (or via
  // /api/stripe/resume) and the next webhook flips this back.
  const status = sub.pause_collection ? "paused" : statusFromStripe(sub.status);

  const env = await getEnvAsync();
  // Resolve the user + prior state in one read so we can upsert by user_id,
  // detect a fresh cancel-at-period-end (no→yes) for the admin alert, and
  // detect a reactivation (locally cancelled → active/trialing) for the
  // setup-restore lifecycle.
  const existingRow = await env.DB_CORE
    .prepare("SELECT user_id, plan, status, cancel_at_period_end FROM subscriptions WHERE stripe_customer_id = ? LIMIT 1")
    .bind(customerId)
    .first<{ user_id: string; plan: string | null; status: string; cancel_at_period_end: number | null }>();
  const metaUserId = (sub.metadata?.mic_user_id as string | undefined) ?? null;
  const userId     = existingRow?.user_id ?? metaUserId;
  if (!userId) {
    log.error("cannot_resolve_user_id", { customerId });
    return;
  }

  const currentPeriodEndSec = readPeriodEndSec(sub);
  const currentPeriodEndsAt = currentPeriodEndSec ? new Date(currentPeriodEndSec * 1000).toISOString() : null;
  const trialEndsAt         = sub.trial_end   ? new Date(sub.trial_end   * 1000).toISOString() : null;
  const cancelledAt         = sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null;

  // Cancel-at-period-end: Stripe keeps status `active` and only sets these.
  // `cancel_at` is the scheduled end; fall back to the period end for display.
  const cancelAtPeriodEnd = sub.cancel_at_period_end ? 1 : 0;
  const cancelAt          = sub.cancel_at ? new Date(sub.cancel_at * 1000).toISOString() : null;
  const wasScheduledToCancel = (existingRow?.cancel_at_period_end ?? 0) === 1;
  const newlyScheduledCancel = cancelAtPeriodEnd === 1 && !wasScheduledToCancel;

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO subscriptions
           (id, user_id, stripe_customer_id, stripe_subscription_id, plan, status,
            trial_ends_at, current_period_ends_at, cancelled_at,
            cancel_at_period_end, cancel_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           stripe_customer_id     = excluded.stripe_customer_id,
           stripe_subscription_id = excluded.stripe_subscription_id,
           plan                   = excluded.plan,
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
        sub.id,
        plan,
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
  writeMetric(env, "stripe.subscription.upserted", { label1: plan, label2: status });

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
  // typically a fresh customer.subscription.created from a new checkout).
  // Restores the saved budget setup (or expires it past 12 months), clears
  // the paused coach connection, and notifies household members.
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
      stripeSubId: sub.id,
    });
  }
}

async function handleInvoicePaymentSucceeded(invoice: Stripe.Invoice) {
  const env = await getEnvAsync();
  const subId       = (invoice as unknown as { subscription?: string | Stripe.Subscription | null }).subscription;
  const stripeSubId = typeof subId === "string" ? subId : subId?.id ?? null;
  if (!stripeSubId) return;

  const periodEnd = (invoice as unknown as { period_end?: number }).period_end;
  if (!periodEnd) return;

  const periodEndIso = new Date(periodEnd * 1000).toISOString();

  // Update whichever subscription table owns this stripe_subscription_id.
  // coach_subscriptions and subscriptions are separate tables — both need
  // to handle invoice.payment_succeeded to flip trialing → active.
  //
  // Exclude `cancelled` rows from the flip: a catchup invoice arriving
  // for a subscription the user already cancelled (final-period billing,
  // a delayed retry, etc.) must NOT resurrect them as `active`. Stripe's
  // own cancel-at-period-end semantics already keep them in a useful
  // state until period_end; reviving a hard-cancel here would corrupt
  // gating + send the user back into the app for a period they didn't
  // intend to pay for.
  await env.DB_CORE
    .prepare(
      `UPDATE coach_subscriptions
       SET status = 'active', current_period_ends_at = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE stripe_subscription_id = ? AND status != 'cancelled'`,
    )
    .bind(periodEndIso, stripeSubId)
    .run();

  await env.DB_CORE
    .prepare(
      `UPDATE subscriptions
       SET status = 'active', current_period_ends_at = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE stripe_subscription_id = ? AND status != 'cancelled'`,
    )
    .bind(periodEndIso, stripeSubId)
    .run();

  await invalidateCacheByStripeSubId(env, stripeSubId);
}

/**
 * Resolve the user_id for whichever subscription table owns this
 * stripe_subscription_id and drop the cached gate row. Two-table lookup
 * because subscription kind isn't passed in to invoice handlers.
 */
async function invalidateCacheByStripeSubId(
  env:         Awaited<ReturnType<typeof getEnvAsync>>,
  stripeSubId: string,
): Promise<void> {
  const { invalidateGateCache, invalidateHouseholdGateCaches } = await import("@/lib/subscription");
  const consumerRow = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ? LIMIT 1")
    .bind(stripeSubId)
    .first<{ user_id: string }>();
  // Consumer sub change fans out to household members (owner bundling);
  // coach sub change does not (coach bundling is unrelated to households).
  if (consumerRow?.user_id) await invalidateHouseholdGateCaches(env, consumerRow.user_id);
  const coachRow = await env.DB_CORE
    .prepare("SELECT coach_id FROM coach_subscriptions WHERE stripe_subscription_id = ? LIMIT 1")
    .bind(stripeSubId)
    .first<{ coach_id: string }>();
  if (coachRow?.coach_id) await invalidateGateCache(env.KV_CACHE, coachRow.coach_id);
}

async function handleInvoicePaymentFailed(invoice: Stripe.Invoice) {
  const env   = await getEnvAsync();
  const admin = createAdminClient();
  const subId = (invoice as unknown as { subscription?: string | Stripe.Subscription | null }).subscription;
  const stripeSubId = typeof subId === "string" ? subId : subId?.id ?? null;
  if (!stripeSubId) return;

  const subRow = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ? LIMIT 1")
    .bind(stripeSubId)
    .first<{ user_id: string }>();

  await env.DB_CORE
    .prepare(
      `UPDATE subscriptions SET status = 'past_due',
         entitlement_lost_at = COALESCE(entitlement_lost_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE stripe_subscription_id = ?`,
    )
    .bind(stripeSubId)
    .run();

  await invalidateCacheByStripeSubId(env, stripeSubId);
  writeMetric(env, "stripe.payment.failed", {});
  if (subRow?.user_id) track(env, "subscription_payment_failed", { userId: subRow.user_id });

  if (subRow?.user_id) {
    const { data: userRes } = await admin.auth.admin.getUserById(subRow.user_id);
    const email = userRes?.user?.email;
    if (email) void sendPaymentFailedEmail(email).catch((err) => log.error("payment_failed_email_failed", { err }));

    // In-app bell + WebSocket + native push (notify() fans out to all three).
    // Deduped per invoice so Stripe's retry deliveries don't re-alert.
    await notify({
      userId:   subRow.user_id,
      type:     "subscription_payment_failed",
      dedupeId: `payment-failed-${invoice.id}`,
      title:    "Payment failed",
      body:     "We couldn't process your subscription payment. Update your payment method to keep your account active.",
      actionUrl: "/app/settings/billing",
    }).catch((err) => log.error("payment_failed_notify_failed", { err }));
  }
}

async function handleSubscriptionDeleted(sub: Stripe.Subscription) {
  const env   = await getEnvAsync();
  const admin = createAdminClient();

  // Coach-side cancellation — coach loses /coach/* access; clients untouched.
  const priceId = primaryPriceId(sub);
  if (subscriptionKindForPriceId(priceId) === "coach") {
    await env.DB_CORE
      .prepare(
        `UPDATE coach_subscriptions
         SET status = 'cancelled', cancelled_at = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE stripe_subscription_id = ?`,
      )
      .bind(new Date().toISOString(), sub.id)
      .run();
    await invalidateCacheByStripeSubId(env, sub.id);
    const coachRow = await env.DB_CORE
      .prepare("SELECT coach_id, plan FROM coach_subscriptions WHERE stripe_subscription_id = ? LIMIT 1")
      .bind(sub.id)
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

  await env.DB_CORE
    .prepare(
      `UPDATE subscriptions
       SET status = 'cancelled', cancelled_at = ?,
           entitlement_lost_at = COALESCE(entitlement_lost_at, ?),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE stripe_subscription_id = ?`,
    )
    .bind(new Date().toISOString(), new Date().toISOString(), sub.id)
    .run();

  await invalidateCacheByStripeSubId(env, sub.id);

  const subRow = await env.DB_CORE
    .prepare("SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ? LIMIT 1")
    .bind(sub.id)
    .first<{ user_id: string }>();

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
 * days post-cancellation and then archived to R2 by the daily cron (see
 * archiveCancelledCoachSessionNotes in src/workers/cron/daily.ts), so a
 * coach who resubscribes inside that window picks up where they left off.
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

async function handleTrialWillEnd(sub: Stripe.Subscription) {
  const admin       = createAdminClient();
  const customerId  = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const userId      = await userIdForCustomer(customerId);
  if (!userId) return;
  const { data: userRes } = await admin.auth.admin.getUserById(userId);
  const email = userRes?.user?.email;
  if (!email) return;

  const trialEnd = sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null;
  const env = await getEnvAsync();
  const tz = (
    await env.DB_CORE
      .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ preferred_timezone: string | null }>()
  )?.preferred_timezone ?? "UTC";
  void sendTrialEndingEmail(email, trialEnd, tz).catch((err) => log.error("trial_ending_email_failed", { err }));
}

// ── Coach subscription upsert ───────────────────────────────────────────────

async function upsertCoachSubscription(
  sub: Stripe.Subscription,
  customerId: string,
  priceId: string | null,
  isCreated: boolean,
): Promise<void> {
  const env = await getEnvAsync();
  const coachPlan = coachPlanForPriceId(priceId);
  if (!coachPlan) {
    log.error("coach_price_id_unknown", { priceId });
    return;
  }

  // Resolve coach user id + prior cancel state: existing row by customer,
  // else metadata.coach_id.
  const existing = await env.DB_CORE
    .prepare("SELECT coach_id, plan, cancel_at_period_end FROM coach_subscriptions WHERE stripe_customer_id = ? LIMIT 1")
    .bind(customerId)
    .first<{ coach_id: string; plan: string | null; cancel_at_period_end: number | null }>();

  let coachId: string | null = existing?.coach_id ?? null;
  if (!coachId) {
    coachId = (sub.metadata?.coach_id as string | undefined) ?? null;
  }
  if (!coachId) {
    log.error("cannot_resolve_coach_id", { customerId });
    return;
  }

  const status        = statusFromStripe(sub.status);
  const periodEnd     = readPeriodEndSec(sub);
  const periodEndIso  = periodEnd ? new Date(periodEnd * 1000).toISOString() : null;
  const trialEnd      = sub.trial_end   ? new Date(sub.trial_end   * 1000).toISOString() : null;
  const cancelledAt   = sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null;
  const limit         = clientLimitForPlan(coachPlan);

  const cancelAtPeriodEnd = sub.cancel_at_period_end ? 1 : 0;
  const cancelAt          = sub.cancel_at ? new Date(sub.cancel_at * 1000).toISOString() : null;
  const wasScheduledToCancel = (existing?.cancel_at_period_end ?? 0) === 1;
  const newlyScheduledCancel = cancelAtPeriodEnd === 1 && !wasScheduledToCancel;

  await env.DB_CORE
    .prepare(
      `INSERT INTO coach_subscriptions
         (id, coach_id, stripe_customer_id, stripe_subscription_id, plan, status,
          client_limit, covers_client_subscriptions, trial_ends_at,
          current_period_ends_at, cancelled_at, cancel_at_period_end, cancel_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
       ON CONFLICT(coach_id) DO UPDATE SET
         stripe_customer_id     = excluded.stripe_customer_id,
         stripe_subscription_id = excluded.stripe_subscription_id,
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
      sub.id,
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
  await invalidateSponsoredClientGates(coachId).catch(() => {});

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
  }

  if (newlyScheduledCancel) {
    await notifyAdminOfScheduledCancel({
      kind:        "coach",
      endsAtIso:   cancelAt ?? periodEndIso,
      stripeSubId: sub.id,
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

// ── Dedupe via webhook_events (compound-audit) ──────────────────────────────

async function alreadyProcessed(eventId: string): Promise<boolean> {
  const env = await getEnvAsync();
  const row = await env.DB_AUDIT
    .prepare(
      `SELECT id FROM webhook_events
       WHERE source = 'stripe' AND payload_hash = ? LIMIT 1`,
    )
    .bind(eventId)
    .first<{ id: string }>();
  return !!row;
}

async function recordProcessed(event: Stripe.Event, rawBody: string): Promise<void> {
  const env = await getEnvAsync();
  // Throws on D1 failure. Side effects with their own dedup keys (subscription
  // upserts, gate-cache invalidation) are idempotent and already committed by
  // the time we get here — but emails like sendSubscriptionRenewedEmail have
  // no per-event idempotency, so a dropped recordProcessed must surface as a
  // 500 and let Stripe retry the whole envelope rather than silently allow
  // the next replay to send a duplicate renewal email.
  await env.DB_AUDIT
    .prepare(
      `INSERT INTO webhook_events
         (id, source, payload_hash, webhook_type, raw_payload, status, processed_at)
       VALUES (?, 'stripe', ?, ?, ?, 'processed', ?)
       ON CONFLICT (source, payload_hash) DO NOTHING`,
    )
    .bind(
      crypto.randomUUID(),
      event.id,
      event.type,
      rawBody,
      new Date().toISOString(),
    )
    .run();
}

// ── Route handler ───────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const sig = req.headers.get("stripe-signature");

  let event: Stripe.Event;
  try {
    event = await verifyStripeSignature(rawBody, sig);
  } catch (err) {
    log.error("signature_verification_failed", { err });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (await alreadyProcessed(event.id)) {
    const env = await getEnvAsync().catch(() => null);
    if (env) writeMetric(env, "stripe.webhook.duplicate", { label1: event.type });
    return NextResponse.json({ received: true, duplicate: true });
  }

  // Order is deliberately: HANDLE → RECORD → MIRROR.
  //   • Handle first so any thrown error short-circuits BEFORE we mark the
  //     event processed (the previous order let a thrown handler land
  //     between mirror + recordProcessed, marking the event processed
  //     without state actually being applied — replay would not catch it).
  //   • Mirror last so that the Cloudflare Queue is a downstream observer,
  //     not a precondition for canonical state.
  try {
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await handleSubscriptionUpsert(
          event.data.object as Stripe.Subscription,
          event.type === "customer.subscription.created",
        );
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
        break;
      case "invoice.payment_succeeded": {
        const invoice = event.data.object as Stripe.Invoice;
        await handleInvoicePaymentSucceeded(invoice);
        const reason = (invoice as unknown as { billing_reason?: string }).billing_reason;
        if (reason === "subscription_cycle") {
          const subId = (invoice as unknown as { subscription?: string }).subscription;
          if (subId) {
            const env   = await getEnvAsync();
            const admin = createAdminClient();
            const subRow = await env.DB_CORE
              .prepare("SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ? LIMIT 1")
              .bind(subId)
              .first<{ user_id: string }>();
            if (subRow?.user_id) {
              const { data: u } = await admin.auth.admin.getUserById(subRow.user_id);
              const email = u?.user?.email;
              if (email) void sendSubscriptionRenewedEmail(email).catch((err) => log.error("renewed_email_failed", { err }));
            }
          }
        }
        break;
      }
      case "invoice.payment_failed":
        await handleInvoicePaymentFailed(event.data.object as Stripe.Invoice);
        break;
      case "customer.subscription.trial_will_end":
        await handleTrialWillEnd(event.data.object as Stripe.Subscription);
        break;
      default:
        break;
    }

    await recordProcessed(event, rawBody);

    // Metric: one data point per processed event type.
    {
      const mEnv = await getEnvAsync().catch(() => null);
      if (mEnv) writeMetric(mEnv, "stripe.webhook.processed", { label1: event.type });
    }

    // Mirror to the Cloudflare Queue last — purely an observer. A queue
    // send failure here must not undo the state changes already applied
    // and recorded above, hence best-effort + caught. Logged with the
    // event id so a missing downstream consumer is reconcilable from
    // Workers tail against the webhook_events table.
    try {
      const env = await getEnvAsync();
      await env.STRIPE_QUEUE.send({
        eventId:    event.id,
        eventType:  event.type,
        rawPayload: rawBody,
        receivedAt: new Date().toISOString(),
      });
    } catch (err) {
      log.error("queue_mirror_failed", { eventId: event.id, eventType: event.type, err });
    }

    void writeAuditLog(req, {
      userId:       null,
      action:       "subscription.updated",
      resourceType: "subscription",
      resourceId:   event.id,
      success:      true,
      metadata:     { event_type: event.type },
    });

    return NextResponse.json({ received: true });
  } catch (err) {
    log.error("handler_error", { eventId: event.id, eventType: event.type, err });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
