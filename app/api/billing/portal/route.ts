/**
 * POST /api/billing/portal
 *
 * Creates a billing-provider customer portal session and returns its URL.
 * Client redirects to it. The portal handles upgrade, downgrade, cancel, and
 * payment-method updates — we never build that UI ourselves.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { storeBilledGuard } from "@/lib/billing/store-billed-guard";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider, providerErrorFields } from "@/lib/billing";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.portal" });

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Store-billed rows (0149) are managed in the app store, not via Paddle.
  const storeBilled = await storeBilledGuard(user.id);
  if (storeBilled) return storeBilled;

  const env = await getEnvAsync();
  // Read the customer ref from PROFILES, not `subscriptions`. The checkout
  // stamps the customer ref on profiles BEFORE any webhook lands (migration
  // 0108), and a local-trial user's `subscriptions` row carries no billing
  // refs until the first webhook arrives. Reading from subscriptions 409'd
  // the portal for that whole post-checkout/pre-webhook window even though
  // the customer exists.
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
      // Stale/deleted customer (provider mapped a Paddle 404). Pass an `err` so
      // this forwards to Sentry as an Issue — a broken customer ref is a real
      // failure, not just a generic 500 the user sees.
      log.error("portal_failed", {
        reason:      result.error,
        customerRef: sub.billing_customer_ref,
        err:         new Error(`portal_session: ${result.error}`),
      });
      return serverError("Could not open billing portal.");
    }
    return NextResponse.json({ url: result.url });
  } catch (err) {
    // Surface the Paddle error code + HTTP status at the ROUTE level (the
    // provider's paddleApi logs them too, but this puts them one grep from the
    // user-facing failure — e.g. 403 `forbidden` = the API key lacks the
    // customer-portal-session permission, vs 404 = wrong-env/stale customer).
    // Passing `err` forwards the Error to Sentry; paddleCode/status ride along
    // as Sentry `extra`.
    log.error("portal_failed", {
      err,
      ...providerErrorFields(err),
      customerRef: sub.billing_customer_ref,
    });
    return serverError("Could not open billing portal.");
  }
}
