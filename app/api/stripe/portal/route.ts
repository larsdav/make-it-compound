/**
 * POST /api/stripe/portal
 *
 * Creates a Stripe Customer Portal session and returns its URL. Client
 * redirects to it. The portal handles upgrade, downgrade, cancel, and
 * payment-method updates — we never build that UI ourselves.
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT stripe_customer_id FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ stripe_customer_id: string | null }>();

  if (!sub?.stripe_customer_id) {
    // User hasn't done their first checkout — there's no Stripe customer to
    // open a portal for. Send them to /pricing to start one.
    return NextResponse.json(
      { error: "No billing record yet. Start your subscription first." },
      { status: 409 },
    );
  }

  let stripe: ReturnType<typeof getStripe>;
  try {
    stripe = getStripe();
  } catch {
    return NextResponse.json({ error: "Billing not configured" }, { status: 503 });
  }

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer:   sub.stripe_customer_id,
      return_url: `${appUrl()}/app/settings/billing`,
    });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[stripe/portal] failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not open billing portal." }, { status: 500 });
  }
}
