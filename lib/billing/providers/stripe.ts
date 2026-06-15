/**
 * Stripe implementation of `BillingProvider`.
 *
 * This is a thin adapter over `lib/stripe.ts` (the low-level SDK wrapper that
 * other modules + the existing test suite still import directly). Every method
 * here is the verbatim Stripe SDK mechanics that previously lived inline in the
 * checkout/portal/cancel/pause routes and `lib/coach/sponsorship.ts` — moved
 * behind the interface with no behavior change.
 */

import type Stripe from "stripe";
import {
  getStripe,
  verifyStripeSignature,
  planForPriceId,
  subscriptionKindForPriceId,
} from "@/lib/stripe";
import { coachPlanForPriceId, coachPriceIdForPlan, coachSeatPriceId } from "@/lib/coach/plans";
import { logger } from "@/lib/log";
import {
  SeatPaymentDeclinedError,
  type BillingPriceRefKey,
  type BillingProvider,
  type CanonicalBillingEvent,
  type CanonicalSubscriptionData,
  type CreateCheckoutInput,
  type EnsureCustomerInput,
  type EnsureCustomerResult,
  type PortalResult,
  type SyncSeatQuantityInput,
} from "../provider";

const log = logger.child({ module: "billing.provider.stripe" });

function isMissingResource(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  const status = (err as { statusCode?: number })?.statusCode;
  return code === "resource_missing" || status === 404;
}

/** Force a seat-price quantity item back to `qty` with no proration — used to
 *  undo a quantity bump after an immediate-charge payment failure so Stripe
 *  matches the seat the caller is about to roll back. */
async function revertSeatQuantity(
  stripe:    ReturnType<typeof getStripe>,
  subId:     string,
  seatPrice: string,
  qty:       number,
): Promise<void> {
  const s = await stripe.subscriptions.retrieve(subId);
  const item = s.items.data.find((i) => i.price?.id === seatPrice);
  if (!item) {
    if (qty > 0) {
      await stripe.subscriptionItems.create({
        subscription: subId, price: seatPrice, quantity: qty, proration_behavior: "none",
      });
    }
    return;
  }
  if (qty <= 0) {
    await stripe.subscriptionItems.del(item.id, { proration_behavior: "none" });
  } else if (item.quantity !== qty) {
    await stripe.subscriptionItems.update(item.id, { quantity: qty, proration_behavior: "none" });
  }
}

// ── Inbound webhook parsing (Stripe → canonical) ────────────────────────────

function statusFromStripe(s: Stripe.Subscription.Status): string {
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

/**
 * Read `current_period_end` from either the SubscriptionItem (modern SDK) or
 * the Subscription itself (older SDK) — Stripe moved this field across versions
 * and we accept both shapes.
 */
function readPeriodEndSec(sub: Stripe.Subscription): number | null {
  const item = sub.items?.data?.[0] as (Stripe.SubscriptionItem & { current_period_end?: number }) | undefined;
  const fromItem = item?.current_period_end;
  const fromSub  = (sub as Stripe.Subscription & { current_period_end?: number }).current_period_end;
  return fromItem ?? fromSub ?? null;
}

function primaryPriceId(sub: Stripe.Subscription): string | null {
  const items = sub.items?.data ?? [];
  // A coach subscription may carry a second, quantity-billed item for
  // sponsored-seat overage (STRIPE_COACH_SEAT_PRICE_ID). The PLAN item is the
  // one that classifies as consumer/coach — prefer it over item order.
  for (const item of items) {
    const id = item?.price?.id ?? null;
    if (id && subscriptionKindForPriceId(id) !== "unknown") return id;
  }
  return items[0]?.price?.id ?? null;
}

function iso(sec: number | null | undefined): string | null {
  return sec ? new Date(sec * 1000).toISOString() : null;
}

function toCanonicalSubscription(sub: Stripe.Subscription): CanonicalSubscriptionData {
  const customerRef = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const priceRef    = primaryPriceId(sub);
  const kind        = subscriptionKindForPriceId(priceRef);
  const productKind: CanonicalSubscriptionData["productKind"] =
    kind === "consumer" ? "consumer" : kind === "coach" ? "coach" : "unknown";
  const plan = kind === "coach" ? coachPlanForPriceId(priceRef) : planForPriceId(priceRef);
  // A set `pause_collection` (the cancel-flow pause offer) keeps Stripe status
  // `active` while invoicing is voided — map it to our local `paused`.
  const status = sub.pause_collection ? "paused" : statusFromStripe(sub.status);
  return {
    productKind,
    priceRef,
    plan,
    status,
    customerRef,
    subscriptionRef:     sub.id,
    currentPeriodEndsAt: iso(readPeriodEndSec(sub)),
    trialEndsAt:         iso(sub.trial_end),
    cancelledAt:         iso(sub.canceled_at),
    cancelAtPeriodEnd:   !!sub.cancel_at_period_end,
    cancelAt:            iso(sub.cancel_at),
    metadata:            (sub.metadata ?? {}) as Record<string, string>,
  };
}

export class StripeBillingProvider implements BillingProvider {
  readonly id = "stripe" as const;

  resolvePriceRef(key: BillingPriceRefKey): string | null {
    switch (key.kind) {
      case "consumer":
        return (key.plan === "monthly"
          ? process.env.STRIPE_MONTHLY_PRICE_ID
          : process.env.STRIPE_ANNUAL_PRICE_ID) ?? null;
      case "coach":
        return coachPriceIdForPlan(key.plan);
      case "coach_seat":
        return coachSeatPriceId();
    }
  }

  async parseWebhook(rawBody: string, headers: Headers): Promise<CanonicalBillingEvent> {
    // Throws on bad/missing signature — the route maps that to 400.
    const event = await verifyStripeSignature(rawBody, headers.get("stripe-signature"));
    const base = { eventId: event.id, eventType: event.type, rawBody };

    switch (event.type) {
      case "customer.subscription.created":
      case "customer.subscription.updated":
        return {
          ...base,
          kind: "subscription_upsert",
          created: event.type === "customer.subscription.created",
          subscription: toCanonicalSubscription(event.data.object as Stripe.Subscription),
        };
      case "customer.subscription.deleted":
        return {
          ...base,
          kind: "subscription_deleted",
          subscription: toCanonicalSubscription(event.data.object as Stripe.Subscription),
        };
      case "invoice.payment_succeeded": {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = (invoice as unknown as { subscription?: string | Stripe.Subscription | null }).subscription;
        const billingReason = (invoice as unknown as { billing_reason?: string }).billing_reason;
        const periodEnd = (invoice as unknown as { period_end?: number }).period_end;
        return {
          ...base,
          kind: "payment_succeeded",
          subscriptionRef:     typeof subId === "string" ? subId : subId?.id ?? null,
          currentPeriodEndsAt: iso(periodEnd ?? null),
          isRenewalCycle:      billingReason === "subscription_cycle",
        };
      }
      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        const subId = (invoice as unknown as { subscription?: string | Stripe.Subscription | null }).subscription;
        return {
          ...base,
          kind: "payment_failed",
          subscriptionRef: typeof subId === "string" ? subId : subId?.id ?? null,
          invoiceRef:      invoice.id ?? null,
        };
      }
      case "customer.subscription.trial_will_end": {
        const sub = event.data.object as Stripe.Subscription;
        return {
          ...base,
          kind: "trial_will_end",
          customerRef: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
          trialEndsAt: iso(sub.trial_end),
        };
      }
      default:
        return { ...base, kind: "unhandled" };
    }
  }

  async ensureCustomer(input: EnsureCustomerInput): Promise<EnsureCustomerResult> {
    const stripe = getStripe();
    let customerRef = input.existingCustomerRef ?? undefined;

    if (customerRef) {
      try {
        const existing = await stripe.customers.retrieve(customerRef);
        if ((existing as { deleted?: boolean }).deleted) customerRef = undefined;
      } catch (err) {
        if (isMissingResource(err)) customerRef = undefined;
        else throw err;
      }
    }

    if (customerRef) return { customerRef, created: false };

    const customer = await stripe.customers.create({
      email: input.email,
      metadata: input.metadata,
    });
    return { customerRef: customer.id, created: true };
  }

  async createCheckout(input: CreateCheckoutInput): Promise<{ url: string }> {
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      ...(input.customerRef
        ? { customer: input.customerRef }
        : { customer_email: input.customerEmail ?? undefined }),
      ...(input.collectPaymentMethodIfRequired
        ? { payment_method_collection: "if_required" as const }
        : {}),
      ...(input.paymentMethodTypes
        ? { payment_method_types: input.paymentMethodTypes as Stripe.Checkout.SessionCreateParams.PaymentMethodType[] }
        : {}),
      ...(input.allowPromotionCodes ? { allow_promotion_codes: true } : {}),
      line_items: [{ price: input.priceRef, quantity: 1 }],
      success_url: input.successUrl,
      cancel_url:  input.cancelUrl,
      // Ties the session back to our user/coach when the webhook fires.
      client_reference_id: input.metadata.mic_user_id ?? input.metadata.coach_id,
      subscription_data: {
        ...(typeof input.grantTrialDays === "number" ? { trial_period_days: input.grantTrialDays } : {}),
        metadata: input.metadata,
      },
      metadata: input.metadata,
    });
    if (!session.url) throw new Error("Checkout session has no URL");
    return { url: session.url };
  }

  async createPortalSession(
    input: { customerRef: string; returnUrl: string },
  ): Promise<PortalResult | { error: "customer_missing" }> {
    const stripe = getStripe();
    try {
      const session = await stripe.billingPortal.sessions.create({
        customer:   input.customerRef,
        return_url: input.returnUrl,
      });
      if (!session.url) throw new Error("Portal session has no URL");
      return { url: session.url };
    } catch (err) {
      if (isMissingResource(err)) return { error: "customer_missing" };
      throw err;
    }
  }

  async scheduleCancelAtPeriodEnd(subscriptionRef: string): Promise<{ endsAt: string | null }> {
    const stripe = getStripe();
    const updated = await stripe.subscriptions.update(subscriptionRef, {
      cancel_at_period_end: true,
    });
    const endsAtSec = updated.cancel_at
      ?? (updated as { current_period_end?: number }).current_period_end
      ?? null;
    return { endsAt: endsAtSec ? new Date(endsAtSec * 1000).toISOString() : null };
  }

  async pauseCollection(subscriptionRef: string, resumesAt: Date): Promise<void> {
    const stripe = getStripe();
    await stripe.subscriptions.update(subscriptionRef, {
      pause_collection: { behavior: "void", resumes_at: Math.floor(resumesAt.getTime() / 1000) },
      // Accepting the pause supersedes any scheduled cancel.
      cancel_at_period_end: false,
    });
  }

  async resumeCollection(subscriptionRef: string): Promise<void> {
    const stripe = getStripe();
    // Empty string is Stripe's documented "clear this field" sentinel.
    await stripe.subscriptions.update(subscriptionRef, { pause_collection: "" });
  }

  async syncSeatQuantity(input: SyncSeatQuantityInput): Promise<void> {
    const { subscriptionRef, seatPriceRef, quantity, chargeNowOnIncrease } = input;
    const stripe = getStripe();
    const stripeSub = await stripe.subscriptions.retrieve(subscriptionRef);
    const seatItem = stripeSub.items.data.find((i) => i.price?.id === seatPriceRef);
    const prevQty  = seatItem?.quantity ?? 0;

    if (quantity === 0) {
      // Dropping back within the included allotment — credit the unused
      // portion to the next invoice rather than cutting a same-day refund.
      if (seatItem) await stripe.subscriptionItems.del(seatItem.id, { proration_behavior: "create_prorations" });
      return;
    }
    if (quantity === prevQty) return;

    const increasing = quantity > prevQty;

    // Apply the quantity change with create_prorations so the proration is
    // queued as a pending invoice item we can invoice (and confirm payment on)
    // ourselves below. A decrease just credits the next invoice.
    if (seatItem) {
      await stripe.subscriptionItems.update(seatItem.id, { quantity, proration_behavior: "create_prorations" });
    } else {
      await stripe.subscriptionItems.create({
        subscription: subscriptionRef, price: seatPriceRef, quantity, proration_behavior: "create_prorations",
      });
    }

    if (!(chargeNowOnIncrease && increasing)) return;

    // Immediate, payment-verified charge for a sponsor-driven increase.
    const customerId = typeof stripeSub.customer === "string" ? stripeSub.customer : stripeSub.customer.id;
    let invoiceId: string | undefined;
    try {
      // Invoicing a subscription pulls in that subscription's pending proration
      // items by default — do NOT also pass pending_invoice_items_behavior
      // (Stripe rejects the combination).
      const invoice = await stripe.invoices.create({
        customer: customerId,
        subscription: subscriptionRef,
        auto_advance: false,
      });
      invoiceId = invoice.id;
      const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
      log.info("seat_overage_invoice", { subscriptionRef, invoiceId, amountDue: finalized.amount_due });
      if ((finalized.amount_due ?? 0) > 0) {
        await stripe.invoices.pay(finalized.id); // throws StripeCardError on a declined card
      }
    } catch (payErr) {
      // Couldn't confirm payment — void the unpaid invoice (keep it out of
      // dunning), revert the quantity so Stripe matches the seat we're about to
      // roll back, then rethrow so the caller fails the sponsor.
      if (invoiceId) {
        await stripe.invoices.voidInvoice(invoiceId).catch((e) =>
          log.error("seat_overage_void_failed", { subscriptionRef, invoiceId, err: e }));
      }
      await revertSeatQuantity(stripe, subscriptionRef, seatPriceRef, prevQty).catch((e) =>
        log.error("seat_overage_revert_failed", { subscriptionRef, err: e }));
      // Translate the Stripe-specific card decline into a provider-neutral error
      // so callers don't have to know about Stripe error types.
      if ((payErr as { type?: string })?.type === "StripeCardError") {
        throw new SeatPaymentDeclinedError(undefined, payErr);
      }
      throw payErr;
    }
  }
}
