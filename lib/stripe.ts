/**
 * Stripe SDK wrapper.
 *
 *   • getStripe()            — lazy-initialised SDK instance. Throws if the
 *                              secret key isn't configured so callers can
 *                              decide whether to fail open or closed.
 *
 *   • PLAN_BY_PRICE_ID       — maps env-configured Stripe price IDs to our
 *                              internal plan enum. Used by the webhook
 *                              handler to derive plan from subscription
 *                              line items.
 *
 *   • verifyStripeSignature  — wraps Stripe SDK signature verification with
 *                              consistent error handling.
 */

import Stripe from "stripe";
import type { SubscriptionPlan } from "@/lib/types/db";

let cached: Stripe | null = null;

export function getStripe(): Stripe {
  if (cached) return cached;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  // Use the fetch-based HTTP client — the SDK's default Node http client
  // doesn't work inside the Cloudflare Workers runtime that OpenNext
  // deploys to, so checkout sessions silently failed before this fix.
  cached = new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
  });
  return cached;
}

/** Reverse-lookup: which of our internal plans does a Stripe price ID map to? */
export function planForPriceId(priceId: string | null | undefined): SubscriptionPlan | null {
  if (!priceId) return null;
  if (priceId === process.env.STRIPE_MONTHLY_PRICE_ID) return "monthly";
  if (priceId === process.env.STRIPE_ANNUAL_PRICE_ID)  return "annual";
  return null;
}

/**
 * Classify a Stripe price id into "consumer" (Compound app) or "coach"
 * (Compound for Coaches). The Stripe webhook handler branches on this to
 * write the right table (subscriptions vs coach_subscriptions).
 */
export type SubscriptionKind = "consumer" | "coach" | "unknown";
export function subscriptionKindForPriceId(priceId: string | null | undefined): SubscriptionKind {
  if (!priceId) return "unknown";
  if (priceId === process.env.STRIPE_MONTHLY_PRICE_ID)        return "consumer";
  if (priceId === process.env.STRIPE_ANNUAL_PRICE_ID)         return "consumer";
  if (priceId === process.env.STRIPE_COACH_STARTER_PRICE_ID)  return "coach";
  if (priceId === process.env.STRIPE_COACH_GROWTH_PRICE_ID)   return "coach";
  if (priceId === process.env.STRIPE_COACH_PRO_PRICE_ID)      return "coach";
  return "unknown";
}

/**
 * Wrap Stripe's webhook signature verification with consistent error handling.
 * Returns the parsed event or throws — the route handler catches and 400s.
 *
 * Rotation support: accepts STRIPE_WEBHOOK_SECRET (current) AND optionally
 * STRIPE_WEBHOOK_SECRET_PREVIOUS during a rotation window. If either
 * verifies the signature, we accept the event. Set the PREVIOUS variable
 * when rotating, leave it unset once Stripe is using the new endpoint.
 */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
): Promise<Stripe.Event> {
  const secrets = [
    process.env.STRIPE_WEBHOOK_SECRET,
    process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS,
  ].filter((s): s is string => typeof s === "string" && s.length > 0);

  if (secrets.length === 0) throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
  if (!signatureHeader) throw new Error("Missing stripe-signature header");

  const stripe = getStripe();
  // Use the async + WebCrypto path. The synchronous `constructEvent` relies on
  // Node's crypto, which is unavailable (or behaves inconsistently) in the
  // Cloudflare Workers runtime OpenNext deploys to — `constructEventAsync`
  // with the SubtleCrypto provider is the supported way to verify there.
  const cryptoProvider = Stripe.createSubtleCryptoProvider();
  let lastErr: unknown;
  for (const secret of secrets) {
    try {
      return await stripe.webhooks.constructEventAsync(
        rawBody,
        signatureHeader,
        secret,
        undefined,
        cryptoProvider,
      );
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("Stripe webhook signature did not match any configured secret");
}
