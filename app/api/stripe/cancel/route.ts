/**
 * POST /api/stripe/cancel
 *
 * Consumer in-app cancellation (step 3 of the cancel flow — the UI has
 * already captured the reason and offered the pause alternative).
 *
 * Order is load-bearing:
 *   1. Record the cancellation reason in compound-audit (THROWS on failure —
 *      we never tell Stripe to cancel without a stored reason).
 *   2. Schedule the cancel at period end via the Stripe API. The user keeps
 *      access until current_period_end; Plaid items are revoked by the
 *      `customer.subscription.deleted` webhook when the period actually ends.
 *   3. Fire analytics with the reason as metadata.
 *
 * The subscriptions D1 row is NOT written here — the Stripe webhook is the
 * only subscription writer (see specs/subscriptions-and-billing.md).
 *
 * Body: { reason: CancellationReason, details?: string }
 * 200:  { ok: true, endsAt: string | null }
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { apiError, badRequest, unauthorized, serverError } from "@/lib/api-error";
import { cancellationInputSchema, recordCancellationReason } from "@/lib/billing/cancellation";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.stripe.cancel" });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = cancellationInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest("Invalid cancellation request", parsed.error.issues);
  }

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare(
      `SELECT stripe_subscription_id, status, cancel_at_period_end, current_period_ends_at
       FROM subscriptions WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      stripe_subscription_id: string | null;
      status: string;
      cancel_at_period_end: number;
      current_period_ends_at: string | null;
    }>();

  if (!sub?.stripe_subscription_id) {
    return apiError(409, "No active subscription to cancel.", { code: "no_subscription" });
  }
  if (sub.status === "cancelled") {
    return apiError(409, "Subscription is already cancelled.", { code: "already_cancelled" });
  }
  if (sub.cancel_at_period_end === 1) {
    return apiError(409, "Subscription is already scheduled to cancel.", { code: "already_scheduled" });
  }

  // 1. Reason first — a failed write aborts before Stripe is touched.
  try {
    await recordCancellationReason(env.DB_AUDIT, {
      userId:    user.id,
      kind:      "consumer",
      reason:    parsed.data.reason,
      details:   parsed.data.details ?? null,
      ip:        req.headers.get("cf-connecting-ip"),
      userAgent: req.headers.get("user-agent"),
    });
  } catch (err) {
    log.error("reason_write_failed", { err });
    return serverError("Could not record your cancellation. Please try again.");
  }

  // 2. Schedule the cancel at period end.
  let stripe: ReturnType<typeof getStripe>;
  try {
    stripe = getStripe();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    const updated = await stripe.subscriptions.update(sub.stripe_subscription_id, {
      cancel_at_period_end: true,
    });
    const endsAtSec = updated.cancel_at
      ?? (updated as { current_period_end?: number }).current_period_end
      ?? null;
    const endsAt = endsAtSec
      ? new Date(endsAtSec * 1000).toISOString()
      : sub.current_period_ends_at;

    // 3. Analytics — reason as metadata. The webhook fires the terminal
    // `subscription_cancelled` event when the period actually ends.
    track(env, "subscription_cancel_requested", {
      userId:   user.id,
      metadata: { reason: parsed.data.reason },
    });

    return NextResponse.json({ ok: true, endsAt });
  } catch (err) {
    log.error("stripe_cancel_failed", { err });
    return serverError("Could not cancel your subscription. Please try again.");
  }
}
