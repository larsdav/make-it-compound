/**
 * POST /api/billing/checkout
 *
 * Body: { plan: "monthly" | "annual" }
 *
 * Creates a billing-provider checkout session for the authenticated user. The
 * user is either:
 *   • Already trialing (subscriptions row created at first auth) — checkout
 *     attaches a payment method and flips the row to `active` on success
 *     via the webhook.
 *   • A returning user whose subscription was cancelled — checkout creates
 *     a fresh subscription and the webhook upserts.
 *
 * Returns the provider-hosted checkout URL; client redirects to it.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider } from "@/lib/billing";
import { validateBody } from "@/lib/validate";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.checkout" });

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

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch (err) {
    log.error("provider_init_failed", { err });
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  const priceId = provider.resolvePriceRef({ kind: "consumer", plan });
  if (!priceId) {
    log.error("missing_price_id_env", { plan });
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  // Reuse the billing customer if we already created one for this user.
  const env = await getEnvAsync();
  const existingSub = await env.DB_CORE
    .prepare("SELECT billing_customer_ref FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ billing_customer_ref: string | null }>();

  try {
    // Ensure a provider customer up front and persist its ref BEFORE checkout —
    // mirrors the coach flow (lib/coach/billing.ts). The webhook correlates a
    // `subscription.created` back to this user primarily via
    // `billing_customer_ref` (metadata/custom_data on the transaction is NOT
    // guaranteed to propagate onto the subscription in Paddle), so the ref must
    // be in D1 before the first event can arrive. A subscriptions row always
    // exists here (ensureSubscription runs at first auth), so the UPDATE always
    // lands. Writing the correlation ref (not plan/status) keeps the webhook's
    // single-writer-of-state invariant intact — same as the coach path.
    const { customerRef, created } = await provider.ensureCustomer({
      kind:                "consumer",
      email:               user.email,
      metadata:            { mic_user_id: user.id, subscription_kind: "consumer" },
      existingCustomerRef: existingSub?.billing_customer_ref ?? null,
    });
    if (created || existingSub?.billing_customer_ref !== customerRef) {
      await env.DB_CORE
        .prepare("UPDATE subscriptions SET billing_customer_ref = ? WHERE user_id = ?")
        .bind(customerRef, user.id)
        .run();
    }

    // Never grant a processor trial — the local free-trial row created at
    // signup is the one and only trial. A subscriptions row already exists for
    // every user who reaches Checkout (ensureSubscription runs at first auth),
    // so a trial here would give them a second TRIAL_DAYS window on top of the
    // no-card local trial (so `grantTrialDays` is intentionally omitted).
    const { url } = await provider.createCheckout({
      kind:          "consumer",
      priceRef:      priceId,
      customerRef,
      customerEmail: user.email,
      paymentMethodTypes: ["card"],
      successUrl:    `${appUrl()}/app?checkout=success`,
      cancelUrl:     `${appUrl()}/pricing?checkout=cancelled`,
      metadata:      { mic_user_id: user.id, mic_plan: plan },
    });
    return NextResponse.json({ url });
  } catch (err) {
    log.error("checkout_session_failed", { userId: user.id, plan, err });
    return serverError("Could not start checkout. Please try again.");
  }
}
