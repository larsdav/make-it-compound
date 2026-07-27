/**
 * POST /api/billing/cancel
 *
 * Consumer in-app cancellation (step 3 of the cancel flow — the UI has
 * already captured the reason and offered the pause alternative).
 *
 * Order is load-bearing:
 *   1. Record the cancellation reason in compound-audit (THROWS on failure —
 *      we never tell the provider to cancel without a stored reason).
 *   2. Schedule the cancel at period end via the billing provider. The user
 *      keeps access until current_period_end; Plaid items are revoked by the
 *      subscription-deleted webhook when the period actually ends.
 *   3. Fire analytics with the reason as metadata.
 *
 * The subscriptions D1 row is NOT written here — the billing webhook is the
 * only subscription writer (see specs/subscriptions-and-billing.md).
 *
 * Body: { reason: CancellationReason, details?: string }
 * 200:  { ok: true, endsAt: string | null }
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { storeBilledGuard } from "@/lib/billing/store-billed-guard";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider, providerErrorFields } from "@/lib/billing";
import { apiError, badRequest, unauthorized, serverError } from "@/lib/api-error";
import { cancellationInputSchema, recordCancellationReason } from "@/lib/billing/cancellation";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.cancel" });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Store-billed rows (0149) are managed in the app store, not via Paddle.
  const storeBilled = await storeBilledGuard(user.id);
  if (storeBilled) return storeBilled;

  const parsed = cancellationInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest("Invalid cancellation request", parsed.error.issues);
  }

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare(
      `SELECT billing_subscription_ref, status, cancel_at_period_end, current_period_ends_at
       FROM subscriptions WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      billing_subscription_ref: string | null;
      status: string;
      cancel_at_period_end: number;
      current_period_ends_at: string | null;
    }>();

  if (!sub?.billing_subscription_ref) {
    return apiError(409, "No active subscription to cancel.", { code: "no_subscription" });
  }
  if (sub.status === "cancelled") {
    return apiError(409, "Subscription is already cancelled.", { code: "already_cancelled" });
  }
  if (sub.cancel_at_period_end === 1) {
    return apiError(409, "Subscription is already scheduled to cancel.", { code: "already_scheduled" });
  }

  // 1. Reason first — a failed write aborts before the provider is touched.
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
  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    const { endsAt: scheduledEndsAt } = await provider.scheduleCancelAtPeriodEnd(sub.billing_subscription_ref);
    const endsAt = scheduledEndsAt ?? sub.current_period_ends_at;

    // 3. Analytics — reason as metadata. The webhook fires the terminal
    // `subscription_cancelled` event when the period actually ends.
    track(env, "subscription_cancel_requested", {
      userId:   user.id,
      metadata: { reason: parsed.data.reason },
    });

    return NextResponse.json({ ok: true, endsAt });
  } catch (err) {
    log.error("billing_cancel_failed", { err, ...providerErrorFields(err) });
    return serverError("Could not cancel your subscription. Please try again.");
  }
}
