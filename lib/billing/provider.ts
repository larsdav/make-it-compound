/**
 * Payment-provider abstraction (resilience layer).
 *
 * WHY THIS EXISTS
 * ---------------
 * The whole app is already decoupled from the payment processor: subscription
 * STATE lives in D1 (`subscriptions` / `coach_subscriptions`) and `gateForApp`
 * reads those columns, never the processor. The processor is only touched at
 * three seams — outbound SDK calls (checkout/portal/cancel/pause/seats), the
 * inbound webhook, and the price-id config. This interface owns the OUTBOUND
 * seam so a second provider (e.g. Paddle, as a warm standby against a Stripe
 * account freeze) is a new implementation behind one interface rather than a
 * codebase-wide rewrite.
 *
 * SCOPE
 * -----
 * Both directions are abstracted: the OUTBOUND SDK surface (checkout, portal,
 * cancel-at-period-end, pause/resume, seat-overage quantity) AND the INBOUND
 * webhook (`parseWebhook` → `CanonicalBillingEvent`), so the webhook handler in
 * `app/api/webhooks/stripe/route.ts` dispatches on processor-neutral events and
 * the provider owns all processor-specific verification + field extraction.
 *
 * IMPLEMENTATIONS
 * ---------------
 *   - `lib/billing/providers/stripe.ts` (today) — wraps `lib/stripe.ts`.
 *   - a future `paddle.ts` plugs in behind the same interface.
 * The active one is resolved by `getBillingProvider()` in `lib/billing`
 * (selected by the `BILLING_PROVIDER` env var, default "stripe"). This file
 * holds only the interface + types so it has no dependency on any concrete
 * provider (no import cycle).
 *
 * INVARIANT PRESERVED: nothing here writes the `subscriptions` /
 * `coach_subscriptions` rows — that remains the webhook's sole job (see
 * specs/subscriptions-and-billing.md). Provider methods perform processor-side
 * actions and return values the caller persists/derives; they never mutate the
 * canonical subscription state directly.
 */

export type BillingProviderId = "stripe" | "paddle";

/** Which subscription product a checkout/customer belongs to. */
export type BillingKind = "consumer" | "coach";

/**
 * An internal plan/seat identity to resolve into THIS processor's opaque price
 * ref. The outbound counterpart to parseWebhook's price→plan classification —
 * each provider owns its own price map (Stripe reads `STRIPE_*_PRICE_ID`,
 * Paddle reads `PADDLE_*_PRICE_ID`), so callers never touch a processor-named
 * env var directly.
 */
export type BillingPriceRefKey =
  | { kind: "consumer"; plan: "monthly" | "annual" }
  | { kind: "coach"; plan: "starter" | "growth" | "pro" }
  | { kind: "coach_seat" };

/**
 * Thrown by `syncSeatQuantity` when an immediate, payment-verified seat charge
 * is declined. Provider-neutral so callers (`lib/coach/sponsorship.ts`) branch
 * on this instead of a Stripe-specific `err.type === "StripeCardError"`.
 */
export class SeatPaymentDeclinedError extends Error {
  readonly code = "seat_payment_declined" as const;
  constructor(message = "Seat payment was declined", readonly cause?: unknown) {
    super(message);
    this.name = "SeatPaymentDeclinedError";
  }
}

export interface EnsureCustomerInput {
  kind:                 BillingKind;
  email:                string;
  /** Our internal id (user_id / coach_id) + any tags to stamp on the customer. */
  metadata:             Record<string, string>;
  /** Existing processor customer ref, if we've created one before. */
  existingCustomerRef?: string | null;
}

export interface EnsureCustomerResult {
  customerRef: string;
  /** True when a NEW customer was created (the prior ref was stale/deleted) —
   *  the caller should persist `customerRef` back to D1. */
  created:     boolean;
}

export interface CreateCheckoutInput {
  kind:        BillingKind;
  /** Opaque processor price ref (Stripe price id today). */
  priceRef:    string;
  /** Resolved customer ref to bill, when we already have one. */
  customerRef?:   string | null;
  /** Used only when `customerRef` is absent (processor creates the customer). */
  customerEmail?: string | null;
  /** Grant a first-checkout trial of N days (coach flow); omit for none. */
  grantTrialDays?: number;
  /** Restrict to specific payment methods (consumer flow passes ["card"]);
   *  omit to let the processor use its configured/automatic methods. */
  paymentMethodTypes?: string[];
  /** Stripe `payment_method_collection: "if_required"` equivalent. */
  collectPaymentMethodIfRequired?: boolean;
  allowPromotionCodes?: boolean;
  successUrl:  string;
  cancelUrl:   string;
  /** Stamped on both the checkout session and the resulting subscription. */
  metadata:    Record<string, string>;
}

export interface PortalResult {
  url: string;
}

export interface SyncSeatQuantityInput {
  /** Processor subscription ref the seat add-on rides on. */
  subscriptionRef: string;
  /** Processor price ref for the seat add-on. */
  seatPriceRef:    string;
  /** Desired billed seat quantity (already computed: activeSeats − included). */
  quantity:        number;
  /**
   * When true AND this is an increase, charge the proration immediately and
   * REQUIRE payment — a decline throws `SeatPaymentDeclinedError` after the
   * provider rolls back the quantity, so the caller can roll back the seat.
   * Omit for background/decrease syncs (increases ride the next invoice;
   * decreases credit it).
   */
  chargeNowOnIncrease?: boolean;
}

/**
 * Canonical, processor-independent subscription snapshot — the normalized view
 * of a created/updated/deleted subscription the webhook handler writes to D1.
 * The provider does ALL processor-specific extraction (status mapping incl.
 * pause→paused, period/trial/cancel timestamps, price→plan classification);
 * the handler consumes these fields verbatim, so it stays processor-neutral.
 */
export interface CanonicalSubscriptionData {
  /** Which table this routes to (consumer→subscriptions, coach→coach_subscriptions). */
  productKind:         BillingKind | "unknown";
  priceRef:            string | null;
  /** Internal plan enum: "monthly"/"annual" (consumer) or a coach plan key, or null. */
  plan:                string | null;
  /** Already normalized to our local SubscriptionStatus vocabulary (incl. "paused"). */
  status:              string;
  customerRef:         string;
  subscriptionRef:     string;
  currentPeriodEndsAt: string | null;
  trialEndsAt:         string | null;
  cancelledAt:         string | null;
  cancelAtPeriodEnd:   boolean;
  cancelAt:            string | null;
  /** Processor metadata we stamped at checkout (mic_user_id / coach_id). */
  metadata:            Record<string, string>;
}

/**
 * Canonical billing event — the processor-independent shape the webhook handler
 * dispatches on. The provider verifies + parses the raw request into one of
 * these (or throws on a bad signature, which the route 400s). `eventId`,
 * `eventType`, and `rawBody` carry the idempotency key + queue-mirror payload.
 */
export type CanonicalBillingEvent =
  | { kind: "subscription_upsert"; eventId: string; eventType: string; rawBody: string;
      created: boolean; subscription: CanonicalSubscriptionData }
  | { kind: "subscription_deleted"; eventId: string; eventType: string; rawBody: string;
      subscription: CanonicalSubscriptionData }
  | { kind: "payment_succeeded"; eventId: string; eventType: string; rawBody: string;
      subscriptionRef: string | null; currentPeriodEndsAt: string | null; isRenewalCycle: boolean }
  | { kind: "payment_failed"; eventId: string; eventType: string; rawBody: string;
      subscriptionRef: string | null; invoiceRef: string | null }
  | { kind: "trial_will_end"; eventId: string; eventType: string; rawBody: string;
      customerRef: string; trialEndsAt: string | null }
  | { kind: "unhandled"; eventId: string; eventType: string; rawBody: string };

export interface BillingProvider {
  readonly id: BillingProviderId;

  /** Resolve an internal plan/seat key to this processor's price ref, or null
   *  when that price isn't configured for this provider. */
  resolvePriceRef(key: BillingPriceRefKey): string | null;

  /** Retrieve-or-create the processor customer (handles a stale/deleted ref). */
  ensureCustomer(input: EnsureCustomerInput): Promise<EnsureCustomerResult>;

  /** Start a hosted checkout; returns the URL the client redirects to. */
  createCheckout(input: CreateCheckoutInput): Promise<{ url: string }>;

  /** Open a hosted billing-management portal for an existing customer. */
  createPortalSession(input: { customerRef: string; returnUrl: string }):
    Promise<PortalResult | { error: "customer_missing" }>;

  /** Schedule cancel-at-period-end; returns the effective end (ISO) if known. */
  scheduleCancelAtPeriodEnd(subscriptionRef: string): Promise<{ endsAt: string | null }>;

  /** Pause billing (void invoices) until `resumesAt`; access is gated meanwhile. */
  pauseCollection(subscriptionRef: string, resumesAt: Date): Promise<void>;

  /** Clear a pause early. */
  resumeCollection(subscriptionRef: string): Promise<void>;

  /** Reconcile the billed seat-overage quantity (see SyncSeatQuantityInput). */
  syncSeatQuantity(input: SyncSeatQuantityInput): Promise<void>;

  /**
   * Verify + parse an inbound webhook request into a canonical event. Throws on
   * a failed signature verification (the route maps that to 400). Returns an
   * `"unhandled"` event for types we don't act on (still recorded for
   * idempotency). The provider owns all processor-specific parsing so the
   * webhook handler is processor-neutral.
   */
  parseWebhook(rawBody: string, headers: Headers): Promise<CanonicalBillingEvent>;
}
