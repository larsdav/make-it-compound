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
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { validateBody } from "@/lib/validate";

const bodySchema = z.object({
  plan: z.enum(["monthly", "annual"]),
});

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = await validateBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;
  const { plan } = parsed.data;

  const priceId = plan === "monthly"
    ? process.env.STRIPE_MONTHLY_PRICE_ID
    : process.env.STRIPE_ANNUAL_PRICE_ID;
  if (!priceId) {
    console.error("[stripe/checkout] missing price ID env var for plan:", plan);
    return NextResponse.json({ error: "Billing not configured" }, { status: 503 });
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
    console.error("[stripe/checkout] init failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Billing not configured" }, { status: 503 });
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
      return NextResponse.json({ error: "Checkout session has no URL" }, { status: 500 });
    }

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[stripe/checkout] failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 500 });
  }
}
