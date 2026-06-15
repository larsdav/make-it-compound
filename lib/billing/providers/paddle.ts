/**
 * Paddle implementation of `BillingProvider` (Paddle Billing API).
 *
 * STATUS: built out but NOT verified against a live Paddle account/sandbox, and
 * NOT the active provider (BILLING_PROVIDER defaults to "stripe"). Everything
 * here is written to documented Paddle Billing shapes; treat as "ready to wire +
 * sandbox-test", not "battle-tested". The two places Paddle genuinely diverges
 * from Stripe are flagged GAP/STRAIN inline and summarised in
 * docs/billing-provider-paddle-findings.md.
 *
 * Paddle Billing REST API: https://developer.paddle.com/api-reference/overview
 *   • Auth: Bearer `PADDLE_API_KEY`; base URL differs by `PADDLE_ENV`.
 *   • Prices: `PADDLE_*_PRICE_ID` (resolvePriceRef / classifyPaddlePrice).
 *   • Webhooks: `Paddle-Signature` HMAC keyed by `PADDLE_WEBHOOK_SECRET`.
 */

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

/** Minimal Paddle REST helper. Returns `data`; throws on non-2xx. */
async function paddleApi<T>(path: string, init?: RequestInit): Promise<T> {
  const key = process.env.PADDLE_API_KEY;
  if (!key) throw new Error("PADDLE_API_KEY is not configured");
  const res = await fetch(`${paddleBaseUrl()}${path}`, {
    ...init,
    headers: {
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string } } | null;
  if (!res.ok) {
    log.error("paddle_api_error", { path, status: res.status, error: body?.error });
    const err = new Error(`Paddle API ${path} → ${res.status}`) as Error & { paddleCode?: string; status?: number };
    err.paddleCode = body?.error?.code;
    err.status = res.status;
    throw err;
  }
  return body?.data as T;
}

// ── Price map (env-backed, mirrors lib/coach/plans.ts for the Stripe side) ──

function paddlePriceEnv(key: BillingPriceRefKey): string | null {
  switch (key.kind) {
    case "consumer":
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

/** Reverse of the price map — classify a Paddle price id for webhook routing. */
function classifyPaddlePrice(priceRef: string | null): {
  productKind: CanonicalSubscriptionData["productKind"];
  plan: string | null;
} {
  if (!priceRef) return { productKind: "unknown", plan: null };
  if (priceRef === process.env.PADDLE_MONTHLY_PRICE_ID) return { productKind: "consumer", plan: "monthly" };
  if (priceRef === process.env.PADDLE_ANNUAL_PRICE_ID)  return { productKind: "consumer", plan: "annual" };
  if (priceRef === process.env.PADDLE_COACH_STARTER_PRICE_ID) return { productKind: "coach", plan: "starter" };
  if (priceRef === process.env.PADDLE_COACH_GROWTH_PRICE_ID)  return { productKind: "coach", plan: "growth" };
  if (priceRef === process.env.PADDLE_COACH_PRO_PRICE_ID)     return { productKind: "coach", plan: "pro" };
  // The seat add-on is a coach price but not a PLAN — leave it unknown so
  // primaryPaddlePrice() skips it the way the Stripe side skips the seat item.
  return { productKind: "unknown", plan: null };
}

// ── Webhook signature (Paddle-Signature HMAC) ───────────────────────────────

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify a Paddle webhook. Header form: `ts=<unix>;h1=<hex>`; the signed payload
 * is `${ts}:${rawBody}`, HMAC-SHA256 keyed by `PADDLE_WEBHOOK_SECRET`. Uses Web
 * Crypto (SubtleCrypto) so it works in the Cloudflare Workers runtime — same
 * reason the Stripe path uses constructEventAsync with the Subtle provider.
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
}

function paddleStatus(s: string): string {
  switch (s) {
    case "active":   return "active";
    case "trialing": return "trialing";
    case "past_due": return "past_due";
    case "paused":   return "paused";
    case "canceled": return "cancelled";
    default:         return "past_due";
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
  const { productKind, plan } = classifyPaddlePrice(priceRef);
  const cancelScheduled = sub.scheduled_change?.action === "cancel";
  return {
    productKind,
    priceRef,
    plan,
    status:              paddleStatus(sub.status),
    customerRef:         sub.customer_id,
    subscriptionRef:     sub.id,
    currentPeriodEndsAt: sub.current_billing_period?.ends_at ?? null,
    // Paddle models trials on the Price, not a top-level trial_end timestamp.
    trialEndsAt:         null,
    cancelledAt:         sub.status === "canceled" ? occurredAt : null,
    cancelAtPeriodEnd:   cancelScheduled,
    cancelAt:            cancelScheduled ? sub.scheduled_change?.effective_at ?? null : null,
    metadata:            sub.custom_data ?? {},
  };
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

  // STRAIN. Hosted-URL path: a Transaction's checkout.url (requires a default
  // payment link configured in Paddle). Trial can't be granted per-checkout
  // (Paddle trials live on the Price) → grantTrialDays is intentionally ignored;
  // model the coach trial as a trial Price instead. See findings.
  async createCheckout(input: CreateCheckoutInput): Promise<{ url: string }> {
    const txn = await paddleApi<{ checkout?: { url?: string } }>("/transactions", {
      method: "POST",
      body: JSON.stringify({
        items: [{ price_id: input.priceRef, quantity: 1 }],
        customer_id: input.customerRef ?? undefined,
        collection_mode: "automatic",
        custom_data: input.metadata,
        checkout: { url: input.successUrl },
      }),
    });
    if (!txn.checkout?.url) {
      throw new PaddleNotImplementedError(
        "createCheckout",
        "no checkout.url — configure a default payment link in Paddle, or adopt " +
          "Paddle.js client-side checkout (see findings)",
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

  // FIT. Paddle's pause takes resume_at directly (cleaner than Stripe).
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

  // GAP. Quantity update is a PATCH /subscriptions/{id} with items[] +
  // proration_billing_mode. The decrease / background path FITS. The
  // `chargeNowOnIncrease` FAIL-CLOSED guarantee does NOT: Paddle collects the
  // proration transaction ASYNCHRONOUSLY (no synchronous finalize/pay/void like
  // Stripe invoices), so we cannot atomically confirm payment before the seat is
  // granted. `prorated_immediately` bills right away, but a decline surfaces
  // later via the `transaction.payment_failed` webhook — NOT as a throw here.
  //
  // ⚠️  Before going live on Paddle, sponsorClient() in lib/coach/sponsorship.ts
  //     must be inverted for this provider to charge-before-grant: create a
  //     standalone one-time Transaction, confirm it reaches `completed`, THEN
  //     write the sponsored_seats row. Until that exists, this throws on the
  //     charge path so we never silently grant an unverified seat.
  async syncSeatQuantity(input: SyncSeatQuantityInput): Promise<void> {
    if (input.chargeNowOnIncrease) {
      throw new SeatPaymentDeclinedError(
        "Paddle has no synchronous seat charge-and-verify; sponsorClient must be " +
          "inverted to charge-before-grant for this provider (see findings)",
      );
    }
    // Background / decrease path (rides the next invoice): set the seat item's
    // quantity. Paddle PATCH replaces items[]; the caller passes the FULL
    // desired billed quantity (already activeSeats − included).
    await paddleApi(`/subscriptions/${input.subscriptionRef}`, {
      method: "PATCH",
      body: JSON.stringify({
        items: input.quantity > 0
          ? [{ price_id: input.seatPriceRef, quantity: input.quantity }]
          : [],
        proration_billing_mode: input.quantity > 0
          ? "prorated_next_billing_period"
          : "full_next_billing_period",
      }),
    });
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
    const eventId = envelope.event_id ?? "";
    const eventType = envelope.event_type ?? "";
    const occurredAt = envelope.occurred_at ?? new Date().toISOString();
    const base = { eventId, eventType, rawBody };
    const data = (envelope.data ?? {}) as Record<string, unknown>;

    switch (eventType) {
      case "subscription.created":
      case "subscription.updated":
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
      // Paddle Billing has no direct trial_will_end event (trials end via a
      // subscription.updated) — nothing to map; fall through to unhandled.
      default:
        return { ...base, kind: "unhandled" };
    }
  }
}
