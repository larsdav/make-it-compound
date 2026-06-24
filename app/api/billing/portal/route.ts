/**
 * POST /api/billing/portal
 *
 * Creates a billing-provider customer portal session and returns its URL.
 * Client redirects to it. The portal handles upgrade, downgrade, cancel, and
 * payment-method updates — we never build that UI ourselves.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider } from "@/lib/billing";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.portal" });

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // Read the customer ref from PROFILES, not `subscriptions`. Since the
  // card-required Paddle trial (migration 0108) the checkout stamps the customer
  // ref on profiles BEFORE any webhook lands, and a brand-new trialing user has
  // no `subscriptions` row until the first webhook arrives. Reading from
  // subscriptions 409'd the portal for that whole post-checkout/pre-webhook
  // window even though the customer exists.
  const sub = await env.DB_CORE
    .prepare("SELECT billing_customer_ref FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ billing_customer_ref: string | null }>();

  if (!sub?.billing_customer_ref) {
    // User hasn't done their first checkout — there's no billing customer to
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
      customerRef: sub.billing_customer_ref,
      returnUrl:   `${appUrl()}/app/settings/billing`,
    });
    if ("error" in result) {
      // Stale/deleted customer — same outcome as before (the provider call threw).
      log.error("portal_failed", { reason: result.error });
      return serverError("Could not open billing portal.");
    }
    return NextResponse.json({ url: result.url });
  } catch (err) {
    log.error("portal_failed", { err });
    return serverError("Could not open billing portal.");
  }
}
