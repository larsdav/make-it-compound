/**
 * Stripe SDK wrapper.
 *
 *   â€¢ getStripe()            â€” lazy-initialised SDK instance. Throws if the
 *                              secret key isn't configured so callers can
 *                              decide whether to fail open or closed.
 *
 *   â€¢ PLAN_BY_PRICE_ID       â€” maps env-configured Stripe price IDs to our
 *                              internal plan enum. Used by the webhook
 *                              handler to derive plan from subscription
 *                              line items.
 *
 *   â€¢ verifyStripeSignature  â€” wraps Stripe SDK signature verification with
 *                              consistent error handling.
 */

import Stripe from "stripe";
import type { SubscriptionPlan } from "@/lib/types/db";

let cached: Stripe | null = null;

export function getStripe(): Stripe {
  if (cached) return cached;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  // apiVersion: omitted so we track the SDK's pinned default. Cloudflare
  // Workers / Edge: use httpClient: Stripe.createFetchHttpClient() if you
  // hit "ReferenceError: process is not defined" â€” for now we run in the
  // Node runtime on /api/* routes.
  cached = new Stripe(key);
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
 * Returns the parsed event or throws â€” the route handler catches and 400s.
 */
export function verifyStripeSignature(rawBody: string, signatureHeader: string | null): Stripe.Event {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured");
  if (!signatureHeader) throw new Error("Missing stripe-signature header");

  return getStripe().webhooks.constructEvent(rawBody, signatureHeader, secret);
}
