/**
 * Payment-provider abstraction (resilience layer).
 *
 * WHY THIS EXISTS
 * ---------------
 * The whole app is already decoupled from the payment processor: subscription
 * STATE lives in D1 (`subscriptions` / `coach_subscriptions`) and `gateForApp`
 * reads those columns, never the processor. The processor is only touched at
 * three seams — outbound API calls (checkout/portal/cancel/pause/seats), the
 * inbound webhook, and the price-id config. This interface owns the OUTBOUND
 * seam so a future second provider is a new implementation behind one interface
 * rather than a codebase-wide rewrite.
 *
 * SCOPE
 * -----
 * Both directions are abstracted: the OUTBOUND API surface (checkout, portal,
 * cancel-at-period-end, pause/resume, seat-overage quantity) AND the INBOUND
 * webhook (`parseWebhook` → `CanonicalBillingEvent`), so the webhook handler in
 * `app/api/webhooks/paddle/route.ts` dispatches on processor-neutral events and
 * the provider owns all processor-specific verification + field extraction.
 *
 * IMPLEMENTATIONS
 * ---------------
 *   - `lib/billing/providers/paddle.ts` — the sole provider (Paddle Billing).
 *     Stripe was removed 2026-06-16; a future provider plugs in behind the same
 *     interface.
 * The active one is resolved by `getBillingProvider()` in `lib/billing`. This
 * file holds only the interface + types so it has no dependency on any concrete
 * provider (no import cycle).
 *
 * INVARIANT PRESERVED: nothing here writes the `subscriptions` /
 * `coach_subscriptions` rows — that remains the webhook's sole job (see
 * specs/subscriptions-and-billing.md). Provider methods perform processor-side
 * actions and return values the caller persists/derives; they never mutate the
 * canonical subscription state directly.
 */

export type BillingProviderId = "paddle";

/** Which subscription product a checkout/customer belongs to. */
export type BillingKind = "consumer" | "coach";

/**
 * An internal plan/seat identity to resolve into THIS processor's opaque price
 * ref. The outbound counterpart to parseWebhook's price→plan classification —
 * the provider owns its own price map (Paddle reads `PADDLE_*_PRICE_ID`), so
 * callers never touch a processor-named env var directly.
 */
export type BillingPriceRefKey =
  | { kind: "consumer"; plan: "monthly" | "annual"; tier?: "base" | "plus" }
  | { kind: "coach"; plan: "starter" | "growth" | "pro" }
  | { kind: "coach_seat" };

/**
 * Thrown by `syncSeatQuantity` when an immediate, payment-verified seat charge
 * is declined. Provider-neutral so callers (`lib/coach/sponsorship.ts`) branch
 * on this instead of a processor-specific card-decline error type.
 */
export class SeatPaymentDeclinedError extends Error {
  readonly code = "seat_payment_declined" as const;
  constructor(message = "Seat payment was declined", readonly cause?: unknown) {
    super(message);
    this.name = "SeatPaymentDeclinedError";
  }
}

/**
 * Thrown by `syncSeatQuantity` when an overage seat can't be added because the
 * subscription is in trial — some processors (Paddle) forbid adding billable
 * items to a trialing subscription. Lets `sponsorClient` surface the clear
 * "available after your trial converts" message instead of a generic failure.
 */
export class SeatTrialBlockedError extends Error {
  readonly code = "seat_trial_blocked" as const;
  constructor(message = "Overage seats can't be added during a trial", readonly cause?: unknown) {
    super(message);
    this.name = "SeatTrialBlockedError";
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
  /** Opaque processor price ref (Paddle price id). */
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
  /** Collect a payment method only if the trial/checkout requires it. */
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

export interface ApplyReferralDiscountResult {
  /** True when the discount is now attached to the subscription's next period. */
  applied: boolean;
  /** Set when the call resolved WITHOUT applying: the subscription's single
   *  discount slot is already occupied and overwriting it would destroy the
   *  existing discount (see applyReferralDiscount). */
  skippedReason?: "existing_discount";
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
  /** Consumer feature tier ('base'|'plus'), orthogonal to `plan` (billing
   *  cycle). Derived from the price id (Plus price → 'plus'). 'base' for any
   *  non-Plus consumer price; null/'base' for coach. */
  tier:                "base" | "plus";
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
  /**
   * A REFUND adjustment that the processor REJECTED (declined at review). Emitted
   * only for `action === "refund"` + a rejected/reversed terminal status — NOT
   * for approvals, credits, or chargebacks. The handler treats it as a passive
   * alert (error-log → Sentry) so a rejected supersede refund is noticed without
   * building full adjustment-status reconciliation (a v1 non-goal). `adjustmentRef`
   * + `transactionRef` locate it in the processor dashboard for manual handling.
   */
  | { kind: "refund_rejected"; eventId: string; eventType: string; rawBody: string;
      adjustmentRef: string | null; transactionRef: string | null; subscriptionRef: string | null }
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

  /**
   * Cancel a subscription IMMEDIATELY at the processor — no period-end grace.
   * Used by ACCOUNT DELETION: the user/coach is being hard-deleted, so there's
   * no "keep access until the period ends" — billing must stop now, before the
   * local `subscriptions`/`coach_subscriptions` row (and its
   * `billing_subscription_ref`) is wiped. MUST be idempotent: cancelling a
   * subscription that is already cancelled, or one the processor no longer knows
   * (404), is a no-op that resolves, NOT a throw — so a retried deletion step
   * doesn't get stuck. Any other processor failure throws (the caller's durable
   * retry handles it; deletion must not proceed to wipe the ref while the
   * processor still bills).
   */
  cancelImmediately(subscriptionRef: string): Promise<void>;

  /**
   * Refund the UNUSED (prorated) remainder of the subscription's current paid
   * period as a partial refund/credit at the processor. Used when a subscription
   * is being superseded mid-period (e.g. a coach whose coach plan bundles the
   * consumer app — their personal consumer sub is now duplication, so its unused
   * days are refunded before it's cancelled). Prorates by (days remaining ÷ days
   * in the period) against the most-recent completed charge.
   *
   * MUST be idempotent + best-effort like {@link cancelImmediately}: a sub the
   * processor no longer knows (404), one with no completed charge to refund (e.g.
   * still trialing — nothing was billed), or an already-refunded transaction is a
   * no-op that RESOLVES, not a throw. Returns the refunded amount in minor units
   * (cents) when a refund was issued, or `null` when there was nothing to refund
   * — callers use it for the user-facing notification, never to gate the cancel.
   * Any OTHER processor failure throws (the caller decides whether to still
   * cancel; a failed refund must be visible, not silently swallowed as $0).
   */
  refundProratedRemainder(subscriptionRef: string): Promise<{ refundedCents: number } | null>;

  /**
   * Switch the subscription's PLAN price IN PLACE (upgrade/downgrade), keeping
   * any other items (e.g. the seat add-on). The provider prorates per its own
   * rules — an active sub is charged/credited immediately; a trial defers to the
   * first paid period. The canonical state (plan, client_limit) is updated by
   * the resulting `subscription.updated` webhook, not here.
   */
  changePlan(subscriptionRef: string, newPlanPriceRef: string): Promise<void>;

  /**
   * Apply the referral give-a-month reward to a subscription's NEXT billing
   * period (growth WS-9, D2): a ONE-TIME (non-recurring) percentage discount —
   * 100% for a monthly plan, a prorated 1/12 (~8.33%) for annual. Provider-side
   * state only; the webhook remains the sole writer of local subscription rows.
   * NOT idempotent at the processor (applying twice stacks another free cycle),
   * so callers must gate via their own claim (lib/referrals' pending→rewarded
   * transition).
   *
   * A processor subscription holds ONE discount slot: attaching a new discount
   * REPLACES whatever is already there (a checkout promo, an earlier unused
   * referral reward). The provider MUST NOT overwrite — an occupied slot
   * resolves `{ applied: false, skippedReason: "existing_discount" }` and the
   * caller records the missed side + tells the user the truth. Throws only on
   * processor failure — the caller records the missed side and alerts the
   * admin (the claim already happened, so nothing retries).
   */
  applyReferralDiscount(subscriptionRef: string, plan: "monthly" | "annual"): Promise<ApplyReferralDiscountResult>;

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
