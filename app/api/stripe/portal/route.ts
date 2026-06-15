/**
 * POST /api/stripe/portal
 *
 * Creates a Stripe Customer Portal session and returns its URL. Client
 * redirects to it. The portal handles upgrade, downgrade, cancel, and
 * payment-method updates — we never build that UI ourselves.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider } from "@/lib/billing";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.stripe.portal" });

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT stripe_customer_id FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ stripe_customer_id: string | null }>();

  if (!sub?.stripe_customer_id) {
    // User hasn't done their first checkout — there's no Stripe customer to
    // open a portal for. Send them to /pricing to start one.
    return apiError(409, "No billing record yet. Start your subscription first.", { code: "no_customer" });
  }

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    const result = await provider.createPortalSession({
      customerRef: sub.stripe_customer_id,
      returnUrl:   `${appUrl()}/app/settings/billing`,
    });
    if ("error" in result) {
      // Stale/deleted customer — same outcome as before (the SDK call threw).
      log.error("portal_failed", { reason: result.error });
      return serverError("Could not open billing portal.");
    }
    return NextResponse.json({ url: result.url });
  } catch (err) {
    log.error("portal_failed", { err });
    return serverError("Could not open billing portal.");
  }
}
