/**
 * POST /api/stripe/checkout
 *
 * Body: { plan: "monthly" | "annual" }
 *
 * Creates a Stripe Checkout session for the authenticated user. The user is
 * either:
 *   • Already trialing (subscriptions row created at first auth) — Checkout
 *     attaches a payment method and flips the row to `active` on success
 *     via the webhook.
 *   • A returning user whose subscription was cancelled — Checkout creates
 *     a fresh Stripe subscription and the webhook upserts.
 *
 * Returns the Stripe-hosted Checkout URL; client redirects to it.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { validateBody } from "@/lib/validate";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.stripe.checkout" });

const bodySchema = z.object({
  plan: z.enum(["monthly", "annual"]),
});

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user || !user.email) return unauthorized();

  const parsed = await validateBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;
  const { plan } = parsed.data;

  const priceId = plan === "monthly"
    ? process.env.STRIPE_MONTHLY_PRICE_ID
    : process.env.STRIPE_ANNUAL_PRICE_ID;
  if (!priceId) {
    log.error("missing_price_id_env", { plan });
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  // Reuse the Stripe customer if we already created one for this user.
  const env = await getEnvAsync();
  const existingSub = await env.DB_CORE
    .prepare("SELECT stripe_customer_id FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ stripe_customer_id: string | null }>();

  let stripe: ReturnType<typeof getStripe>;
  try {
    stripe = getStripe();
  } catch (err) {
    log.error("stripe_init_failed", { err });
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    const session = await stripe.checkout.sessions.create({
      mode:               "subscription",
      payment_method_types: ["card"],
      customer:           existingSub?.stripe_customer_id ?? undefined,
      customer_email:     existingSub?.stripe_customer_id ? undefined : user.email,
      // user_id in client_reference_id ties the Checkout session back to our
      // profile when the webhook fires (in case the customer is new).
      client_reference_id: user.id,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${appUrl()}/app?checkout=success`,
      cancel_url:  `${appUrl()}/pricing?checkout=cancelled`,
      // Pass our internal user_id and plan tag through to the eventual
      // subscription so the webhook handler can correlate.
      subscription_data: {
        // Never grant a Stripe trial — the local free-trial row created at
        // signup is the one and only trial. A subscriptions row already exists
        // for every user who reaches Checkout (ensureSubscription runs at
        // first auth), so passing trial_period_days here would give them a
        // second TRIAL_DAYS window on top of the no-card local trial.

        metadata: {
          mic_user_id: user.id,
          mic_plan:    plan,
        },
      },
      metadata: {
        mic_user_id: user.id,
        mic_plan:    plan,
      },
    });

    if (!session.url) {
      return serverError("Checkout session has no URL");
    }

    return NextResponse.json({ url: session.url });
  } catch (err) {
    log.error("checkout_session_failed", { userId: user.id, plan, err });
    return serverError("Could not start checkout. Please try again.");
  }
}
