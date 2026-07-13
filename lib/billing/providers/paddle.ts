/**
 * Paddle implementation of `BillingProvider` (Paddle Billing API) — the SOLE
 * payment provider (Stripe was removed 2026-06-16).
 *
 * STATUS: built out but UNVERIFIED against a live Paddle account; the prod
 * cutover (live secrets + Default Payment Link + sandbox/live end-to-end
 * verification + deploy) is a gated follow-up. Everything here is written to
 * documented Paddle Billing shapes; treat as "ready to wire + sandbox-test".
 * The two places Paddle genuinely strains (checkout via Default Payment Link,
 * seat charge-before-grant via poll-confirm) are flagged GAP/STRAIN inline and
 * summarised in docs/billing-provider-paddle-findings.md.
 *
 * Paddle Billing REST API: https://developer.paddle.com/api-reference/overview
 *   • Auth: Bearer `PADDLE_API_KEY`; base URL differs by `PADDLE_ENV`.
 *   • Prices: `PADDLE_*_PRICE_ID` (resolvePriceRef / classifyPaddlePrice).
 *   • Webhooks: `Paddle-Signature` HMAC keyed by `PADDLE_WEBHOOK_SECRET`.
 */

import {
  SeatPaymentDeclinedError,
  SeatTrialBlockedError,
  type ApplyReferralDiscountResult,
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
import { logger } from "@/lib/log";

const log = logger.child({ module: "billing.provider.paddle" });

class PaddleNotImplementedError extends Error {
  constructor(method: string, reason: string) {
    super(`Paddle.${method} not implemented: ${reason}`);
    this.name = "PaddleNotImplementedError";
  }
}

function paddleBaseUrl(): string {
  return (process.env.PADDLE_ENV ?? "sandbox") === "production"
    ? "https://api.paddle.com"
    : "https://sandbox-api.paddle.com";
}

// Outbound Paddle calls run INSIDE a user request (checkout/portal/cancel/plan
// change). A bare fetch() has no timeout, so a slow/hung Paddle API would stall
// the user's action for the platform's full wall-clock limit. Bound it so we
// fail fast instead. One retry on a transient failure (network/timeout/429/5xx)
// for idempotent GETs only — POSTs that mutate billing state must never be
// silently retried (double-charge/double-cancel risk; the webhook/poller owns
// reconciliation).
const PADDLE_API_TIMEOUT_MS = 10_000;

/** Minimal Paddle REST helper. Returns `data`; throws on non-2xx or timeout. */
async function paddleApi<T>(path: string, init?: RequestInit): Promise<T> {
  const key = process.env.PADDLE_API_KEY;
  if (!key) throw new Error("PADDLE_API_KEY is not configured");

  const method = (init?.method ?? "GET").toUpperCase();
  const retryable = method === "GET";
  const maxAttempts = retryable ? 2 : 1;

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${paddleBaseUrl()}${path}`, {
        ...init,
        signal: AbortSignal.timeout(PADDLE_API_TIMEOUT_MS),
        headers: {
          "Authorization": `Bearer ${key}`,
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      // Network error or timeout (AbortSignal.timeout → TimeoutError).
      lastErr = err;
      if (retryable && attempt < maxAttempts) continue;
      log.error("paddle_api_fetch_failed", { path, attempt, err });
      throw err;
    }

    const body = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string } } | null;
    if (!res.ok) {
      // Transient server-side / rate-limit responses are worth one retry on GET.
      if (retryable && attempt < maxAttempts && (res.status === 429 || res.status >= 500)) {
        lastErr = new Error(`Paddle API ${path} → ${res.status}`);
        continue;
      }
      log.error("paddle_api_error", { path, status: res.status, error: body?.error });
      const err = new Error(`Paddle API ${path} → ${res.status}`) as Error & { paddleCode?: string; status?: number };
      err.paddleCode = body?.error?.code;
      err.status = res.status;
      throw err;
    }
    return body?.data as T;
  }
  // Unreachable in practice (loop either returns or throws), but satisfies TS.
  throw lastErr ?? new Error(`Paddle API ${path} failed`);
}

// ── Price map (env-backed; the provider owns outbound price resolution) ──

function paddlePriceEnv(key: BillingPriceRefKey): string | null {
  switch (key.kind) {
    case "consumer":
      if (key.tier === "plus") {
        // `|| null` (not ??) so an empty placeholder env before Plus launch
        // resolves to null → checkout returns billing_unconfigured rather than
        // creating a checkout against an empty price id.
        return (key.plan === "monthly"
          ? process.env.PADDLE_PLUS_MONTHLY_PRICE_ID
          : process.env.PADDLE_PLUS_ANNUAL_PRICE_ID) || null;
      }
      return (key.plan === "monthly"
        ? process.env.PADDLE_MONTHLY_PRICE_ID
        : process.env.PADDLE_ANNUAL_PRICE_ID) ?? null;
    case "coach":
      return ({
        starter: process.env.PADDLE_COACH_STARTER_PRICE_ID,
        growth:  process.env.PADDLE_COACH_GROWTH_PRICE_ID,
        pro:     process.env.PADDLE_COACH_PRO_PRICE_ID,
      }[key.plan]) ?? null;
    case "coach_seat":
      return process.env.PADDLE_COACH_SEAT_PRICE_ID ?? null;
  }
}

/** Reverse of the price map — classify a Paddle price id for webhook routing.
 *  `tier` is the consumer feature tier ('base'|'plus'), orthogonal to `plan`
 *  (billing cycle). A Plus price id → consumer + tier 'plus'; everything else
 *  is 'base'. (An empty/unset PADDLE_PLUS_* env never matches a real price id —
 *  the `!priceRef` guard above is the only empty-string case, and it returns
 *  early.) */
function classifyPaddlePrice(priceRef: string | null): {
  productKind: CanonicalSubscriptionData["productKind"];
  plan: string | null;
  tier: "base" | "plus";
} {
  if (!priceRef) return { productKind: "unknown", plan: null, tier: "base" };
  if (priceRef === process.env.PADDLE_MONTHLY_PRICE_ID) return { productKind: "consumer", plan: "monthly", tier: "base" };
  if (priceRef === process.env.PADDLE_ANNUAL_PRICE_ID)  return { productKind: "consumer", plan: "annual",  tier: "base" };
  if (priceRef === process.env.PADDLE_PLUS_MONTHLY_PRICE_ID) return { productKind: "consumer", plan: "monthly", tier: "plus" };
  if (priceRef === process.env.PADDLE_PLUS_ANNUAL_PRICE_ID)  return { productKind: "consumer", plan: "annual",  tier: "plus" };
  if (priceRef === process.env.PADDLE_COACH_STARTER_PRICE_ID) return { productKind: "coach", plan: "starter", tier: "base" };
  if (priceRef === process.env.PADDLE_COACH_GROWTH_PRICE_ID)  return { productKind: "coach", plan: "growth",  tier: "base" };
  if (priceRef === process.env.PADDLE_COACH_PRO_PRICE_ID)     return { productKind: "coach", plan: "pro",     tier: "base" };
  // The seat add-on is a coach price but not a PLAN — leave it unknown so
  // primaryPaddlePrice() skips it so the plan item is the one classified.
  return { productKind: "unknown", plan: null, tier: "base" };
}

// ── Webhook signature (Paddle-Signature HMAC) ───────────────────────────────

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Replay-protection window. Paddle signs `ts` (unix seconds) into the payload;
// we reject envelopes whose timestamp is too far from now so a captured-but-
// never-delivered request can't be replayed indefinitely. Event-id dedup
// (webhook_events) already blocks replay of a PROCESSED event; this closes the
// window on one that errored out before recordProcessed ran. 5 min tolerance
// absorbs clock skew + Paddle's own retry latency. Paddle recommends ~5s but a
// webhook can legitimately be retried minutes later, so we stay generous.
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * Verify a Paddle webhook. Header form: `ts=<unix>;h1=<hex>`; the signed payload
 * is `${ts}:${rawBody}`, HMAC-SHA256 keyed by `PADDLE_WEBHOOK_SECRET`. Uses Web
 * Crypto (SubtleCrypto) so it works in the Cloudflare Workers runtime.
 */
async function verifyPaddleSignature(rawBody: string, header: string | null): Promise<void> {
  const secret = process.env.PADDLE_WEBHOOK_SECRET;
  if (!secret) throw new Error("PADDLE_WEBHOOK_SECRET is not configured");
  if (!header) throw new Error("Missing Paddle-Signature header");

  const parts = Object.fromEntries(
    header.split(";").map((kv) => {
      const [k, v] = kv.split("=");
      return [k?.trim(), v?.trim()] as const;
    }),
  );
  const ts = parts["ts"];
  const h1 = parts["h1"];
  if (!ts || !h1) throw new Error("Malformed Paddle-Signature header");

  // Reject stale/future timestamps BEFORE the HMAC check — bounds the replay
  // window. A valid signature over an ancient `ts` is still a replay.
  const tsSeconds = Number(ts);
  if (!Number.isFinite(tsSeconds)) throw new Error("Malformed Paddle-Signature timestamp");
  const skew = Math.abs(Date.now() / 1000 - tsSeconds);
  if (skew > SIGNATURE_TOLERANCE_SECONDS) throw new Error("Paddle signature timestamp outside tolerance");

  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${ts}:${rawBody}`));
  const computed = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!timingSafeEqualHex(computed, h1)) throw new Error("Paddle signature mismatch");
}

// ── Paddle entity → canonical mapping ───────────────────────────────────────

interface PaddleSubItem { price?: { id?: string }; quantity?: number }
interface PaddleSubscription {
  id: string;
  customer_id: string;
  status: string;
  items?: PaddleSubItem[];
  current_billing_period?: { ends_at?: string | null } | null;
  scheduled_change?: { action?: string; effective_at?: string | null } | null;
  custom_data?: Record<string, string> | null;
  /** Paddle subs carry at most ONE discount; non-null = the slot is occupied. */
  discount?: { id?: string | null } | null;
}

// A transaction (for prorated refunds). `details.line_items[].totals.total` is
// the tax-inclusive grand total per line in minor units (string), and
// `billing_period` is the paid window we prorate the refund against.
interface PaddleTransaction {
  id?: string;
  billing_period?: { starts_at?: string | null; ends_at?: string | null } | null;
  details?: {
    line_items?: Array<{ id?: string; totals?: { total?: string | null } | null }>;
  } | null;
}

function paddleStatus(s: string): string {
  switch (s) {
    case "active":   return "active";
    case "trialing": return "trialing";
    case "past_due": return "past_due";
    case "paused":   return "paused";
    case "canceled": return "cancelled";
    // Unknown/inactive Paddle statuses (e.g. "archived") must not trigger
    // dunning — default to "cancelled" so access is revoked cleanly rather
    // than spuriously sending payment-failure alerts.
    default:         return "cancelled";
  }
}

/** The PLAN item's price id (skip the seat add-on), mirroring primaryPriceId(). */
function primaryPaddlePrice(sub: PaddleSubscription): string | null {
  const items = sub.items ?? [];
  for (const it of items) {
    const id = it.price?.id ?? null;
    if (id && classifyPaddlePrice(id).productKind !== "unknown") return id;
  }
  return items[0]?.price?.id ?? null;
}

function toCanonicalSubscription(sub: PaddleSubscription, occurredAt: string): CanonicalSubscriptionData {
  const priceRef = primaryPaddlePrice(sub);
  const { productKind, plan, tier } = classifyPaddlePrice(priceRef);
  const cancelScheduled = sub.scheduled_change?.action === "cancel";
  return {
    productKind,
    priceRef,
    plan,
    tier,
    status:              paddleStatus(sub.status),
    customerRef:         sub.customer_id,
    subscriptionRef:     sub.id,
    currentPeriodEndsAt: sub.current_billing_period?.ends_at ?? null,
    // During a Paddle trial the subscription status is 'trialing' and its
    // `current_billing_period.ends_at` IS the trial end (the date the first
    // real charge happens). For a non-trial sub there's no trial, so null.
    // (The trial lives on the Paddle Price — card-required, charged at this
    // date unless cancelled. Card-required trial flow, 2026-06-24.)
    trialEndsAt:         sub.status === "trialing" ? (sub.current_billing_period?.ends_at ?? null) : null,
    cancelledAt:         sub.status === "canceled" ? occurredAt : null,
    cancelAtPeriodEnd:   cancelScheduled,
    cancelAt:            cancelScheduled ? sub.scheduled_change?.effective_at ?? null : null,
    metadata:            sub.custom_data ?? {},
  };
}

/** The id of a subscription's most-recent transaction, or null if none/error. */
async function latestTransactionId(subscriptionRef: string): Promise<string | null> {
  const txns = await paddleApi<{ id?: string }[]>(
    `/transactions?subscription_id=${subscriptionRef}&order_by=created_at[DESC]&per_page=1`,
  ).catch(() => null);
  return txns?.[0]?.id ?? null;
}

/**
 * Poll for the NEW proration transaction created by an immediate-proration
 * PATCH and wait until it reaches a terminal state. Returns true if collected
 * (completed/paid), false on a terminal failure (canceled/past_due) OR timeout.
 * Used to synchronously confirm an immediate seat-overage proration charge so
 * the sponsor flow stays fail-closed.
 *
 * `baselineTxnId` is the latest transaction id captured BEFORE the PATCH: until
 * a transaction whose id differs from it appears we keep waiting, so we never
 * confirm on the subscription's pre-existing (already-paid) transaction — which
 * would grant a seat without the proration ever being collected. If no new
 * transaction materializes within the window we time out → fail closed.
 *
 * SANDBOX-VERIFY: the transactions endpoint shape + status vocabulary
 * (Paddle statuses: draft|ready|billed|paid|completed|canceled|past_due).
 */
async function pollProrationChargeCompleted(
  subscriptionRef: string,
  baselineTxnId: string | null,
): Promise<boolean> {
  const ATTEMPTS = 6;
  const DELAY_MS = 1500;
  for (let i = 0; i < ATTEMPTS; i++) {
    const txn = await paddleApi<{ id?: string; status?: string }[]>(
      `/transactions?subscription_id=${subscriptionRef}&order_by=created_at[DESC]&per_page=1`,
    ).catch(() => null);
    const latest = txn?.[0];
    // Only evaluate a transaction that is NOT the pre-PATCH baseline — otherwise
    // a stale, already-completed prior charge would falsely confirm payment.
    if (latest?.id && latest.id !== baselineTxnId) {
      if (latest.status === "completed" || latest.status === "paid") return true;
      if (latest.status === "canceled" || latest.status === "past_due") return false;
    }
    if (i < ATTEMPTS - 1) await new Promise((r) => setTimeout(r, DELAY_MS));
  }
  return false; // no confirmed new charge within the window → fail closed
}

export class PaddleBillingProvider implements BillingProvider {
  readonly id = "paddle" as const;

  resolvePriceRef(key: BillingPriceRefKey): string | null {
    return paddlePriceEnv(key);
  }

  // Paddle has Customers (POST/GET /customers). Paddle dedupes by email itself:
  // creating with an existing email returns 409 `customer_already_exists`, so we
  // fall back to a list-by-email lookup to recover the existing id.
  async ensureCustomer(input: EnsureCustomerInput): Promise<EnsureCustomerResult> {
    if (input.existingCustomerRef) {
      const existing = await paddleApi<{ id: string; status: string }>(
        `/customers/${input.existingCustomerRef}`,
      ).catch(() => null);
      if (existing && existing.status !== "archived") {
        return { customerRef: existing.id, created: false };
      }
    }
    try {
      const created = await paddleApi<{ id: string }>("/customers", {
        method: "POST",
        body: JSON.stringify({ email: input.email, custom_data: input.metadata }),
      });
      return { customerRef: created.id, created: true };
    } catch (err) {
      if ((err as { paddleCode?: string }).paddleCode === "customer_already_exists") {
        const list = await paddleApi<{ id: string }[]>(
          `/customers?email=${encodeURIComponent(input.email)}`,
        );
        if (list?.[0]?.id) return { customerRef: list[0].id, created: false };
      }
      throw err;
    }
  }

  // Create a transaction; Paddle returns its `checkout.url` = the Default
  // Payment Link (set in Checkout settings to our /checkout Paddle.js page) +
  // `?_ptxn=<txn>`. We deliberately do NOT pass a per-transaction `checkout.url`
  // override: that triggers a separate domain-approval requirement
  // (transaction_checkout_url_domain_is_not_approved), whereas the Default
  // Payment Link is approved by being set. The post-payment redirect rides in
  // `custom_data.return_url` as a same-origin PATH (the /checkout page reads it
  // from the completion event; stored as a path so the open-redirect guard
  // accepts it). Trial can't be granted per-checkout (Paddle trials live on the
  // Price) → grantTrialDays is ignored and warned below; model the coach trial as
  // a trial Price instead. See findings.
  async createCheckout(input: CreateCheckoutInput): Promise<{ url: string }> {
    if (input.grantTrialDays != null) {
      log.warn("grantTrialDays ignored — configure trial on the Paddle Price object instead");
    }
    const su = new URL(input.successUrl);
    const txn = await paddleApi<{ checkout?: { url?: string } }>("/transactions", {
      method: "POST",
      body: JSON.stringify({
        items: [{ price_id: input.priceRef, quantity: 1 }],
        ...(input.customerRef ? { customer_id: input.customerRef } : {}),
        custom_data: { ...input.metadata, return_url: `${su.pathname}${su.search}` },
      }),
    });
    if (!txn.checkout?.url) {
      throw new PaddleNotImplementedError(
        "createCheckout",
        "no checkout.url — set the Default Payment Link to your /checkout page in " +
          "Paddle → Checkout settings",
      );
    }
    return { url: txn.checkout.url };
  }

  // FIT. POST /customers/{id}/portal-sessions → urls.general.overview.
  async createPortalSession(
    input: { customerRef: string; returnUrl: string },
  ): Promise<PortalResult | { error: "customer_missing" }> {
    try {
      const session = await paddleApi<{ urls: { general: { overview: string } } }>(
        `/customers/${input.customerRef}/portal-sessions`,
        { method: "POST", body: JSON.stringify({}) },
      );
      // GAP (minor): Paddle's portal has no per-session return_url (account
      // setting) — input.returnUrl is intentionally unused.
      return { url: session.urls.general.overview };
    } catch (err) {
      if ((err as { status?: number }).status === 404) return { error: "customer_missing" };
      throw err;
    }
  }

  // FIT. effective_from=next_billing_period schedules cancel-at-period-end.
  async scheduleCancelAtPeriodEnd(subscriptionRef: string): Promise<{ endsAt: string | null }> {
    const sub = await paddleApi<{ scheduled_change?: { effective_at?: string } }>(
      `/subscriptions/${subscriptionRef}/cancel`,
      { method: "POST", body: JSON.stringify({ effective_from: "next_billing_period" }) },
    );
    return { endsAt: sub.scheduled_change?.effective_at ?? null };
  }

  // effective_from=immediately cancels NOW (used by account deletion, before the
  // local ref is wiped). Idempotent: a subscription that's already cancelled
  // (paddleCode `subscription_update_when_canceled`) or one Paddle no longer
  // knows (404) is treated as success so a retried deletion step doesn't wedge.
  async cancelImmediately(subscriptionRef: string): Promise<void> {
    try {
      await paddleApi(`/subscriptions/${subscriptionRef}/cancel`, {
        method: "POST",
        body: JSON.stringify({ effective_from: "immediately" }),
      });
    } catch (err) {
      const e = err as Error & { paddleCode?: string; status?: number };
      if (e.status === 404 || e.paddleCode === "subscription_update_when_canceled") {
        log.info("paddle_cancel_immediately_idempotent", { subscriptionRef, paddleCode: e.paddleCode, status: e.status });
        return;
      }
      throw err;
    }
  }

  // Refund the unused remainder of the current paid period as a PARTIAL refund.
  // Paddle has no "refund the rest of the period" primitive, so we: (1) find the
  // subscription's most-recent COMPLETED transaction (the charge for the current
  // period), (2) prorate each line's total by (days remaining ÷ days in period),
  // (3) POST /adjustments action=refund with per-item partial amounts.
  //
  // Best-effort + idempotent (mirrors cancelImmediately): a 404, a still-trialing
  // sub with no completed charge, or an already-refunded transaction all resolve
  // to null (nothing refunded) rather than throwing — the caller still cancels.
  // Returns the total refunded in cents so the caller can tell the user.
  async refundProratedRemainder(subscriptionRef: string): Promise<{ refundedCents: number } | null> {
    // Pull the most-recent COMPLETED transaction with its line items + period.
    // (order_by created_at DESC, status=completed → the charge covering "now".)
    const txns = await paddleApi<PaddleTransaction[]>(
      `/transactions?subscription_id=${subscriptionRef}&status=completed&order_by=created_at[DESC]&per_page=1`,
    ).catch((err) => {
      const e = err as Error & { status?: number };
      if (e.status === 404) return null; // sub the processor no longer knows
      throw err;
    });
    const txn = txns?.[0];
    if (!txn?.id) {
      log.info("paddle_refund_no_completed_txn", { subscriptionRef });
      return null; // trialing / never charged → nothing to refund
    }

    // Proration factor from the transaction's billing period. If the period is
    // missing/degenerate or already fully elapsed, there's nothing to refund.
    const start = txn.billing_period?.starts_at ? Date.parse(txn.billing_period.starts_at) : NaN;
    const end   = txn.billing_period?.ends_at ? Date.parse(txn.billing_period.ends_at) : NaN;
    const now   = Date.now();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || now >= end) {
      log.info("paddle_refund_period_elapsed", { subscriptionRef, txnId: txn.id });
      return null;
    }
    const fraction = Math.min(1, Math.max(0, (end - Math.max(now, start)) / (end - start)));
    if (fraction <= 0) return null;

    // Prorate each line's grand total (tax-inclusive, minor units). Paddle wants
    // the refund amount per transaction ITEM (line item id), as a string in minor
    // units. Round each line down so the sum never exceeds what was charged.
    const items = (txn.details?.line_items ?? [])
      .map((li) => {
        const lineTotal = Number(li.totals?.total ?? "0");
        const amount = Math.floor(lineTotal * fraction);
        return li.id && amount > 0
          ? { item_id: li.id, type: "partial" as const, amount: String(amount) }
          : null;
      })
      .filter((i): i is { item_id: string; type: "partial"; amount: string } => i !== null);
    if (items.length === 0) {
      log.info("paddle_refund_zero_prorated", { subscriptionRef, txnId: txn.id, fraction });
      return null;
    }
    const refundedCents = items.reduce((sum, i) => sum + Number(i.amount), 0);

    try {
      await paddleApi("/adjustments", {
        method: "POST",
        body: JSON.stringify({
          action: "refund",
          transaction_id: txn.id,
          reason: "Superseded by coach plan (bundles the consumer app)",
          items,
        }),
      });
    } catch (err) {
      const e = err as Error & { paddleCode?: string; status?: number };
      // Already refunded / amount over the remaining balance / transaction no
      // longer in a refundable state → treat as a no-op success (idempotent retry
      // of a partially-processed supersede). Codes verified against Paddle's
      // adjustments error reference 2026-07-01 — the "already fully refunded" code
      // is `..._item_has_already_been_fully_adjusted`, NOT the intuitive
      // `..._already_fully_refunded` (that string does not exist). Any other error
      // is real and must surface.
      if (
        e.status === 404 ||
        e.paddleCode === "adjustment_transaction_item_has_already_been_fully_adjusted" ||
        e.paddleCode === "adjustment_amount_above_remaining_allowed" ||
        e.paddleCode === "adjustment_transaction_invalid_status_for_refund"
      ) {
        log.info("paddle_refund_idempotent_noop", { subscriptionRef, txnId: txn.id, paddleCode: e.paddleCode, status: e.status });
        return null;
      }
      throw err;
    }
    log.info("paddle_refund_prorated", { subscriptionRef, txnId: txn.id, refundedCents, fraction });
    return { refundedCents };
  }

  // Referral give-a-month reward (growth WS-9): mint a percentage discount
  // (100% = the whole next monthly cycle free; annual gets the prorated 1/12
  // — the D2 decision) and attach it effective from the next billing period.
  // Not checkout-enabled — it can only ever be attached server-side here.
  // Paddle REJECTS non-recurring discounts on subscriptions
  // (`subscription_one_off_discount_not_valid`, sandbox-verified 2026-07-13),
  // so "one-time" is expressed as recur:true capped at ONE billing period via
  // maximum_recurring_intervals — Paddle drops it from the sub after that
  // period, freeing the single discount slot.
  async applyReferralDiscount(
    subscriptionRef: string,
    plan: "monthly" | "annual",
  ): Promise<ApplyReferralDiscountResult> {
    // A Paddle subscription holds ONE discount — PATCHing a new one REPLACES
    // whatever is attached (a recurring checkout promo, an earlier unused
    // referral reward), destroying it once this one-time discount is consumed.
    // An occupied slot therefore resolves as skipped, never overwrites; the
    // caller records the missed side and words the notification honestly.
    const sub = await paddleApi<PaddleSubscription>(`/subscriptions/${subscriptionRef}`);
    if (sub.discount) {
      log.info("paddle_referral_discount_skipped_existing", {
        subscriptionRef,
        existingDiscountId: sub.discount.id ?? null,
      });
      return { applied: false, skippedReason: "existing_discount" };
    }

    const discount = await paddleApi<{ id: string }>("/discounts", {
      method: "POST",
      body: JSON.stringify({
        description:          `Referral reward — give-a-month (${plan})`,
        type:                 "percentage",
        amount:               plan === "monthly" ? "100" : "8.33",
        recur:                true,
        maximum_recurring_intervals: 1,
        enabled_for_checkout: false,
      }),
    });
    await paddleApi(`/subscriptions/${subscriptionRef}`, {
      method: "PATCH",
      body: JSON.stringify({
        discount: { id: discount.id, effective_from: "next_billing_period" },
      }),
    });
    return { applied: true };
  }

  // Switch the plan price in place. Paddle PATCH replaces items[], so we GET the
  // current items, swap the PLAN item's price (keeping the seat add-on + its
  // quantity), and PATCH. Active sub → prorate immediately (charge/credit the
  // difference); trial → defer to the first paid period (can't charge a trial).
  async changePlan(subscriptionRef: string, newPlanPriceRef: string): Promise<void> {
    const sub = await paddleApi<PaddleSubscription>(`/subscriptions/${subscriptionRef}`);
    const items = sub.items ?? [];
    const nextItems = items
      .map((i) => {
        const id = i.price?.id ?? null;
        if (!id) return null;
        // The PLAN item classifies as consumer/coach; the seat add-on is
        // "unknown" — swap only the plan price, keep everything else.
        const isPlan = classifyPaddlePrice(id).productKind !== "unknown";
        return { price_id: isPlan ? newPlanPriceRef : id, quantity: i.quantity ?? 1 };
      })
      .filter((i): i is { price_id: string; quantity: number } => i !== null);
    if (!nextItems.some((i) => i.price_id === newPlanPriceRef)) {
      nextItems.push({ price_id: newPlanPriceRef, quantity: 1 });
    }
    await paddleApi(`/subscriptions/${subscriptionRef}`, {
      method: "PATCH",
      body: JSON.stringify({
        items: nextItems,
        // A TRIALING sub has nothing to prorate yet, and Paddle REJECTS any
        // prorated/full billing mode for a trialing item change with
        // `subscription_trialing_items_update_invalid_options` — the only valid
        // mode is `do_not_bill` (the new price simply applies when the trial
        // converts). An active sub prorates the difference immediately.
        proration_billing_mode: sub.status === "trialing" ? "do_not_bill" : "prorated_immediately",
      }),
    });
  }

  // Paddle's pause takes resume_at directly.
  async pauseCollection(subscriptionRef: string, resumesAt: Date): Promise<void> {
    await paddleApi(`/subscriptions/${subscriptionRef}/pause`, {
      method: "POST",
      body: JSON.stringify({ effective_from: "immediately", resume_at: resumesAt.toISOString() }),
    });
  }

  // FIT. POST /subscriptions/{id}/resume.
  async resumeCollection(subscriptionRef: string): Promise<void> {
    await paddleApi(`/subscriptions/${subscriptionRef}/resume`, {
      method: "POST",
      body: JSON.stringify({ effective_from: "immediately" }),
    });
  }

  // Seat-overage quantity. Paddle PATCH /subscriptions/{id} REPLACES items[],
  // so we fetch current items and resend the full list (plan item(s) unchanged)
  // with the seat item at the new quantity — otherwise we'd drop the plan.
  //
  // chargeNowOnIncrease (sponsor-driven increase): bill the proration NOW
  // (`prorated_immediately`) AND confirm payment before returning, so
  // sponsorClient's existing write→charge→rollback flow stays fail-closed for
  // Paddle too. Paddle collects asynchronously, so we poll the resulting
  // transaction to a terminal state; non-completion reverts the quantity and
  // throws SeatPaymentDeclinedError (the seat is never granted unpaid).
  // Decrease/background callers omit it: the change rides the next invoice.
  async syncSeatQuantity(input: SyncSeatQuantityInput): Promise<void> {
    const { subscriptionRef, seatPriceRef, quantity, chargeNowOnIncrease } = input;

    const sub = await paddleApi<PaddleSubscription>(`/subscriptions/${subscriptionRef}`);
    const items = sub.items ?? [];
    const prevQty = items.find((i) => i.price?.id === seatPriceRef)?.quantity ?? 0;
    if (quantity === prevQty) return;
    const increasing = quantity > prevQty;

    // Paddle FORBIDS adding/removing items on a trialing subscription (and any
    // quantity change must be do_not_bill). So overage seats can't be added
    // until the trial converts. Read Paddle's LIVE status (our DB copy can lag)
    // and surface a clear trial block instead of the raw API error. Increases
    // throw (caller rolls the seat back with the right message); decreases
    // (revoke) no-op and let the post-conversion reconcile catch up.
    if (sub.status === "trialing") {
      if (increasing) throw new SeatTrialBlockedError();
      return;
    }

    // Every non-seat item unchanged; seat item at the new quantity (dropped at 0).
    const baseItems = items
      .filter((i) => i.price?.id && i.price.id !== seatPriceRef)
      .map((i) => ({ price_id: i.price!.id!, quantity: i.quantity ?? 1 }));
    const withSeat = (qty: number) =>
      qty > 0 ? [...baseItems, { price_id: seatPriceRef, quantity: qty }] : baseItems;

    const chargeNow = !!chargeNowOnIncrease && increasing;
    // Capture the latest transaction id BEFORE the PATCH so the post-PATCH poll
    // can distinguish the new proration charge from any pre-existing (already
    // settled) transaction on the subscription. Only needed for the chargeNow path.
    const baselineTxnId = chargeNow ? await latestTransactionId(subscriptionRef) : null;

    await paddleApi(`/subscriptions/${subscriptionRef}`, {
      method: "PATCH",
      body: JSON.stringify({
        items: withSeat(quantity),
        proration_billing_mode: chargeNow
          ? "prorated_immediately"
          : increasing ? "prorated_next_billing_period" : "do_not_bill",
      }),
    });

    if (!chargeNow) return;

    // Confirm the immediate proration was actually collected. Revert + fail
    // closed on a decline/timeout so the caller rolls the seat back.
    const collected = await pollProrationChargeCompleted(subscriptionRef, baselineTxnId);
    if (!collected) {
      await paddleApi(`/subscriptions/${subscriptionRef}`, {
        method: "PATCH",
        body: JSON.stringify({ items: withSeat(prevQty), proration_billing_mode: "do_not_bill" }),
      }).catch((e) => log.error("paddle_seat_revert_failed", { subscriptionRef, err: e }));
      throw new SeatPaymentDeclinedError("Paddle did not confirm the seat proration payment");
    }
  }

  // Verify the Paddle-Signature HMAC, then map the event to a canonical event.
  async parseWebhook(rawBody: string, headers: Headers): Promise<CanonicalBillingEvent> {
    await verifyPaddleSignature(rawBody, headers.get("paddle-signature"));

    const envelope = JSON.parse(rawBody) as {
      event_id?: string;
      event_type?: string;
      occurred_at?: string;
      data?: Record<string, unknown>;
    };
    // Reject a verified-but-malformed envelope with no event_id rather than
    // falling back to "" — an empty id collapses the webhook_events dedup key,
    // so two such events would dedup against each other and one would be
    // silently dropped. A real Paddle event always carries event_id.
    if (!envelope.event_id) throw new Error("Paddle webhook missing event_id");
    const eventId = envelope.event_id;
    const eventType = envelope.event_type ?? "";
    const occurredAt = envelope.occurred_at ?? new Date().toISOString();
    const base = { eventId, eventType, rawBody };
    const data = (envelope.data ?? {}) as Record<string, unknown>;

    switch (eventType) {
      case "subscription.created":
      case "subscription.updated":
      case "subscription.activated":
        return {
          ...base,
          kind: "subscription_upsert",
          created: eventType === "subscription.created",
          subscription: toCanonicalSubscription(data as unknown as PaddleSubscription, occurredAt),
        };
      case "subscription.canceled":
        return {
          ...base,
          kind: "subscription_deleted",
          subscription: toCanonicalSubscription(data as unknown as PaddleSubscription, occurredAt),
        };
      case "transaction.completed": {
        const txn = data as { subscription_id?: string; origin?: string; billing_period?: { ends_at?: string } };
        return {
          ...base,
          kind: "payment_succeeded",
          subscriptionRef:     txn.subscription_id ?? null,
          currentPeriodEndsAt: txn.billing_period?.ends_at ?? null,
          // Paddle's `origin` distinguishes the first charge from a renewal.
          isRenewalCycle:      txn.origin === "subscription_recurring",
        };
      }
      case "transaction.payment_failed": {
        const txn = data as { id?: string; subscription_id?: string };
        return {
          ...base,
          kind: "payment_failed",
          subscriptionRef: txn.subscription_id ?? null,
          invoiceRef:      txn.id ?? null,
        };
      }
      case "adjustment.updated": {
        // Passive alert ONLY for a REJECTED refund (our supersede flow's refund
        // could be declined at Paddle review). Approvals, credits, chargebacks,
        // and the initial pending_approval creation stay `unhandled` — we do not
        // reconcile adjustment status (v1 non-goal). Adjustment status vocab:
        // pending_approval|approved|rejected|reversed (verified 2026-07-01).
        const adj = data as {
          id?: string; action?: string; status?: string;
          transaction_id?: string; subscription_id?: string;
        };
        if (adj.action === "refund" && (adj.status === "rejected" || adj.status === "reversed")) {
          return {
            ...base,
            kind: "refund_rejected",
            adjustmentRef:   adj.id ?? null,
            transactionRef:  adj.transaction_id ?? null,
            subscriptionRef: adj.subscription_id ?? null,
          };
        }
        return { ...base, kind: "unhandled" };
      }
      // Paddle Billing has no direct trial_will_end event (trials end via a
      // subscription.updated) — nothing to map; fall through to unhandled.
      default:
        return { ...base, kind: "unhandled" };
    }
  }
}
