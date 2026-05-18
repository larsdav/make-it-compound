/**
 * POST /api/webhooks/stripe
 *
 * Stripe webhook handler.
 *
 *   1. Read the raw body BEFORE parsing — Stripe signs the bytes.
 *   2. Verify signature using STRIPE_WEBHOOK_SECRET; reject 400 on failure.
 *   3. Dedupe by Stripe event.id (Stripe replays on connection error).
 *   4. Dispatch to a handler per event type — each handler is idempotent
 *      because we upsert by stripe_customer_id / stripe_subscription_id.
 *   5. Audit-log every successful event.
 *
 * Events handled:
 *   • customer.subscription.created   → upsert subscription row
 *   • customer.subscription.updated   → update plan / status / period end
 *   • customer.subscription.deleted   → mark cancelled
 *   • invoice.payment_succeeded       → bump current_period_ends_at
 *   • invoice.payment_failed          → set past_due + queue user email
 *   • customer.subscription.trial_will_end → queue trial-ending email
 *
 * Idempotency: Stripe event.id is unique. We record processed events in the
 * existing `webhook_events` table (originally built for Plaid) so any retry
 * is a no-op.
 */

import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyStripeSignature, planForPriceId, subscriptionKindForPriceId } from "@/lib/stripe";
import { coachPlanForPriceId, clientLimitForPlan } from "@/lib/coach/billing";
import { writeAuditLog } from "@/lib/audit";
import {
  sendTrialEndingEmail,
  sendPaymentFailedEmail,
  sendSubscriptionCancelledEmail,
  sendSubscriptionRenewedEmail,
} from "@/lib/email";
import type { SubscriptionInsert, SubscriptionStatus } from "@/supabase/types";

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
  const item = sub.items?.data?.[0];
  return item?.price?.id ?? null;
}

async function userIdForCustomer(stripeCustomerId: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("subscriptions")
    .select("user_id")
    .eq("stripe_customer_id", stripeCustomerId)
    .maybeSingle();
  if (data?.user_id) return data.user_id;

  // Fallback: pull customer.metadata.mic_user_id from Stripe.
  // We don't import getStripe here because subscription.created (the
  // first event we see) carries metadata already.
  return null;
}

// (Placeholder helper for future expansion when Stripe expands customer on
// subscription objects. We currently resolve email via auth.admin.getUserById.)

// ── Event handlers ───────────────────────────────────────────────────────────

async function handleSubscriptionUpsert(sub: Stripe.Subscription) {
  const admin       = createAdminClient();
  const customerId  = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const priceId     = primaryPriceId(sub);
  const kind        = subscriptionKindForPriceId(priceId);

  // ── Compound for Coaches branch ───────────────────────────────────────────
  // Coach subs are completely separate from consumer subs — different table,
  // different gating, different lifecycle. Detect via price id and bail early.
  if (kind === "coach") {
    await upsertCoachSubscription(sub, customerId, priceId);
    return;
  }

  const plan        = planForPriceId(priceId) ?? "monthly"; // default if mapping missing
  const status      = statusFromStripe(sub.status);

  // Prefer client_reference_id / metadata when this is the user's first
  // Stripe subscription (no row exists keyed by stripe_customer_id yet).
  const metaUserId = (sub.metadata?.mic_user_id as string | undefined) ?? null;
  const existingUserId = await userIdForCustomer(customerId);
  const userId = existingUserId ?? metaUserId;

  if (!userId) {
    console.error("[stripe/webhook] cannot resolve user_id for customer", customerId);
    return;
  }

  // current_period_end is on the subscription item, not the subscription itself,
  // in the modern Stripe API. Fall back to the subscription-level field if both
  // exist for back-compat.
  const item                  = sub.items?.data?.[0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const currentPeriodEndSec   = (item as any)?.current_period_end ?? (sub as any).current_period_end;
  const currentPeriodEndsAt   = currentPeriodEndSec ? new Date(currentPeriodEndSec * 1000).toISOString() : null;
  const trialEndsAt           = sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null;
  const cancelledAt           = sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null;

  const row: SubscriptionInsert = {
    user_id:                userId,
    stripe_customer_id:     customerId,
    stripe_subscription_id: sub.id,
    plan,
    status,
    trial_ends_at:          trialEndsAt,
    current_period_ends_at: currentPeriodEndsAt,
    cancelled_at:           cancelledAt,
  };

  const { error } = await admin
    .from("subscriptions")
    .upsert(row, { onConflict: "user_id" });

  if (error) {
    console.error("[stripe/webhook] subscription upsert failed:", error.message);
    throw error;
  }
}

async function handleInvoicePaymentSucceeded(invoice: Stripe.Invoice) {
  const admin = createAdminClient();
  const subId = (invoice as unknown as { subscription?: string | Stripe.Subscription | null }).subscription;
  const stripeSubId = typeof subId === "string" ? subId : subId?.id ?? null;
  if (!stripeSubId) return; // not a subscription invoice (e.g. one-off)

  const periodEnd = (invoice as unknown as { period_end?: number }).period_end;
  if (!periodEnd) return;

  await admin
    .from("subscriptions")
    .update({
      status:                 "active",
      current_period_ends_at: new Date(periodEnd * 1000).toISOString(),
    })
    .eq("stripe_subscription_id", stripeSubId);
}

async function handleInvoicePaymentFailed(invoice: Stripe.Invoice) {
  const admin = createAdminClient();
  const subId = (invoice as unknown as { subscription?: string | Stripe.Subscription | null }).subscription;
  const stripeSubId = typeof subId === "string" ? subId : subId?.id ?? null;
  if (!stripeSubId) return;

  // Look up user_id + email so we can notify.
  const { data: subRow } = await admin
    .from("subscriptions")
    .select("user_id")
    .eq("stripe_subscription_id", stripeSubId)
    .maybeSingle();

  await admin
    .from("subscriptions")
    .update({ status: "past_due" })
    .eq("stripe_subscription_id", stripeSubId);

  if (subRow?.user_id) {
    const { data: userRes } = await admin.auth.admin.getUserById(subRow.user_id);
    const email = userRes?.user?.email;
    if (email) void sendPaymentFailedEmail(email).catch(() => undefined);
  }
}

async function handleSubscriptionDeleted(sub: Stripe.Subscription) {
  const admin = createAdminClient();

  // Coach-side cancellation — coach loses /coach/* access but their clients
  // are untouched. Their consumer subs (if any) continue independently.
  const priceId = primaryPriceId(sub);
  if (subscriptionKindForPriceId(priceId) === "coach") {
    await admin
      .from("coach_subscriptions")
      .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
      .eq("stripe_subscription_id", sub.id);
    return;
  }

  await admin
    .from("subscriptions")
    .update({
      status:        "cancelled",
      cancelled_at:  new Date().toISOString(),
    })
    .eq("stripe_subscription_id", sub.id);

  const { data: subRow } = await admin
    .from("subscriptions")
    .select("user_id")
    .eq("stripe_subscription_id", sub.id)
    .maybeSingle();

  if (subRow?.user_id) {
    // Revoke all Plaid Items — stop paying Plaid per-Item for a cancelled
    // customer. Local rows stay (account/transaction history preserved);
    // only the bank connection is severed. Audit-logged inside the helper.
    const { revokeAllUserPlaidItems } = await import("@/lib/plaid/revoke");
    await revokeAllUserPlaidItems(subRow.user_id, "subscription_cancelled")
      .catch((err) => {
        console.error("[stripe/webhook] plaid revocation failed:",
          err instanceof Error ? err.message : err);
      });

    const { data: userRes } = await admin.auth.admin.getUserById(subRow.user_id);
    const email = userRes?.user?.email;
    if (email) void sendSubscriptionCancelledEmail(email).catch(() => undefined);
  }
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
  void sendTrialEndingEmail(email, trialEnd).catch(() => undefined);
}

// ── Coach subscription upsert (Compound for Coaches) ────────────────────────

async function upsertCoachSubscription(
  sub: Stripe.Subscription,
  customerId: string,
  priceId: string | null,
): Promise<void> {
  const admin     = createAdminClient();
  const coachPlan = coachPlanForPriceId(priceId);
  if (!coachPlan) {
    console.error("[stripe/webhook] coach price id did not resolve to a plan:", priceId);
    return;
  }

  // Resolve coach user id. Three possible sources, tried in order:
  //   1. existing coach_subscriptions row keyed by stripe_customer_id
  //   2. subscription.metadata.coach_id (set by createCoachCheckoutSession)
  //   3. Stripe customer.metadata.coach_id
  const { data: existing } = await admin
    .from("coach_subscriptions")
    .select("coach_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();

  let coachId: string | null = existing?.coach_id ?? null;
  if (!coachId) {
    const metaCoachId = (sub.metadata?.coach_id as string | undefined) ?? null;
    coachId = metaCoachId;
  }
  if (!coachId) {
    console.error("[stripe/webhook] cannot resolve coach_id for customer", customerId);
    return;
  }

  const status     = statusFromStripe(sub.status);
  const item       = sub.items?.data?.[0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const periodEnd  = (item as any)?.current_period_end ?? (sub as any).current_period_end;
  const trialEnd   = sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null;
  const cancelledAt = sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null;

  await admin.from("coach_subscriptions").upsert(
    {
      coach_id:                    coachId,
      stripe_customer_id:          customerId,
      stripe_subscription_id:      sub.id,
      plan:                        coachPlan,
      status,
      client_limit:                clientLimitForPlan(coachPlan),
      covers_client_subscriptions: false,
      trial_ends_at:               trialEnd,
      current_period_ends_at:      periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      cancelled_at:                cancelledAt,
    },
    { onConflict: "coach_id" },
  );

  // Keep coach_profiles.client_limit in lockstep so any UI that reads from
  // there (pre-subscription) reflects the new authoritative cap.
  await admin
    .from("coach_profiles")
    .update({ client_limit: clientLimitForPlan(coachPlan) })
    .eq("id", coachId);
}

// ── Dedupe ──────────────────────────────────────────────────────────────────
// Reuse the existing webhook_events table (also used by Plaid). payload_hash
// uniqueness gives us at-most-once processing.

async function alreadyProcessed(eventId: string): Promise<boolean> {
  const admin = createAdminClient();
  // We hash the eventId itself into payload_hash for Stripe entries. This is
  // distinguishable from Plaid entries via source='stripe'.
  const { data } = await admin
    .from("webhook_events")
    .select("id")
    .eq("source", "stripe")
    .eq("payload_hash", eventId)
    .maybeSingle();
  return !!data;
}

async function recordProcessed(event: Stripe.Event, rawBody: string): Promise<void> {
  const admin = createAdminClient();
  await admin.from("webhook_events").insert({
    source:           "stripe",
    payload_hash:     event.id,
    webhook_type:     event.type,
    webhook_code:     null,
    item_id:          null,
    raw_payload:      JSON.parse(rawBody),
    signature_header: null,
    status:           "processed",
    processed_at:     new Date().toISOString(),
  });
}

// ── Route handler ───────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const sig = req.headers.get("stripe-signature");

  let event: Stripe.Event;
  try {
    event = verifyStripeSignature(rawBody, sig);
  } catch (err) {
    console.error("[stripe/webhook] signature verification failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // Idempotency
  if (await alreadyProcessed(event.id)) {
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await handleSubscriptionUpsert(event.data.object as Stripe.Subscription);
        break;
      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
        break;
      case "invoice.payment_succeeded": {
        const invoice = event.data.object as Stripe.Invoice;
        await handleInvoicePaymentSucceeded(invoice);
        // Renewed-email is sent only when this is NOT the first invoice
        // (which is handled by subscription.created). Stripe sets
        // billing_reason='subscription_cycle' on renewals.
        const reason = (invoice as unknown as { billing_reason?: string }).billing_reason;
        if (reason === "subscription_cycle") {
          const subId = (invoice as unknown as { subscription?: string }).subscription;
          if (subId) {
            const admin = createAdminClient();
            const { data: subRow } = await admin
              .from("subscriptions")
              .select("user_id")
              .eq("stripe_subscription_id", subId)
              .maybeSingle();
            if (subRow?.user_id) {
              const { data: u } = await admin.auth.admin.getUserById(subRow.user_id);
              const email = u?.user?.email;
              if (email) void sendSubscriptionRenewedEmail(email).catch(() => undefined);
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
        // Unhandled event types succeed silently so Stripe doesn't retry.
        break;
    }

    await recordProcessed(event, rawBody);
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
    console.error("[stripe/webhook] handler error:", err instanceof Error ? err.message : err);
    // Returning 500 makes Stripe retry — desirable for transient errors.
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}

