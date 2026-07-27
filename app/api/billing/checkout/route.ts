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
import { getBillingProvider, providerErrorFields } from "@/lib/billing";
import { validateBody } from "@/lib/validate";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.checkout" });

const bodySchema = z.object({
  plan: z.enum(["monthly", "annual"]),
  // Feature tier — 'plus' resolves the Compound Plus price ids. Optional +
  // defaults to base so existing callers (the base checkout) are unchanged.
  tier: z.enum(["base", "plus"]).optional(),
});

function appUrl(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user || !user.email) return unauthorized();

  // Store-billed rows (0149): a LIVE Apple/Google-billed sub must never reach
  // Paddle checkout — that would mint a SECOND subscription and double-bill.
  const { storeBilledGuard } = await import("@/lib/billing/store-billed-guard");
  const storeBilled = await storeBilledGuard(user.id);
  if (storeBilled) return storeBilled;

  const parsed = await validateBody(req, bodySchema);
  if (!parsed.ok) return parsed.response;
  const { plan, tier } = parsed.data;

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch (err) {
    log.error("provider_init_failed", { err });
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  const priceId = provider.resolvePriceRef({ kind: "consumer", plan, tier });
  if (!priceId) {
    log.error("missing_price_id_env", { plan, tier });
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  // Reuse the billing customer if we already created one for this user.
  const env = await getEnvAsync();
  // Read the prior customer ref from PROFILES (always exists) — a local-trial
  // user's subscriptions row carries no billing refs yet (migration 0108).
  const existingProfile = await env.DB_CORE
    .prepare("SELECT billing_customer_ref FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ billing_customer_ref: string | null }>();

  try {
    // Ensure a provider customer up front and persist its ref BEFORE checkout.
    // The webhook correlates a `subscription.created` back to this user via the
    // customer ref (metadata/custom_data on the transaction is NOT guaranteed to
    // propagate onto the subscription in Paddle), so the ref must be in D1
    // before the first event can arrive. We stamp it on PROFILES (not
    // subscriptions): the subscriptions row doesn't exist until the trial's
    // first webhook lands, but the profile always does. Writing only the
    // correlation ref keeps the webhook's single-writer-of-state invariant.
    const { customerRef, created } = await provider.ensureCustomer({
      kind:                "consumer",
      email:               user.email,
      metadata:            { mic_user_id: user.id, subscription_kind: "consumer" },
      existingCustomerRef: existingProfile?.billing_customer_ref ?? null,
    });
    if (created || existingProfile?.billing_customer_ref !== customerRef) {
      await env.DB_CORE
        .prepare("UPDATE profiles SET billing_customer_ref = ? WHERE id = ?")
        .bind(customerRef, user.id)
        .run();
    }

    // Paddle Prices carry NO trial (2026-07-07 — the 14-day trial is card-free
    // and tracked locally by ensureSubscription): a subscription created from
    // checkout starts PAID, charged immediately, and its webhook overwrites
    // the local trial row via ON CONFLICT(user_id). `grantTrialDays` stays
    // omitted (Paddle models trials on the Price, not per-checkout — and our
    // Prices define none).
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
    log.error("checkout_session_failed", { userId: user.id, plan, err, ...providerErrorFields(err) });
    return serverError("Could not start checkout. Please try again.");
  }
}
