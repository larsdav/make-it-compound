/**
 * POST /api/coach/stripe/cancel
 *
 * Coach in-app cancellation. Coaches with active clients must acknowledge
 * the impact (clients lose the coaching relationship; their own Compound
 * accounts are unaffected) before the cancel is accepted — the UI shows the
 * warning, this route re-enforces it server-side via `acknowledgeClients`.
 *
 * Same ordering contract as the consumer route: reason lands in
 * compound-audit BEFORE the Stripe call. The cancel is scheduled at period
 * end; when Stripe fires `customer.subscription.deleted`, the webhook ends
 * all active coach_connections and queues the client notification emails
 * (which never include the coach's reason).
 *
 * Body: { reason, details?, acknowledgeClients?: boolean }
 * 200:  { ok: true, endsAt: string | null, activeClients: number }
 * 409 code "acknowledge_required": { activeClients } — UI must re-submit
 *     with acknowledgeClients: true after the coach checks the box.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { apiError, badRequest, serverError } from "@/lib/api-error";
import { cancellationInputSchema, recordCancellationReason } from "@/lib/billing/cancellation";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.stripe.cancel" });

const coachCancelSchema = cancellationInputSchema.extend({
  acknowledgeClients: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  // 404 (not 401) — /coach/* surfaces are not enumerable to non-coaches.
  if (!user) return new NextResponse(null, { status: 404 });

  const parsed = coachCancelSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest("Invalid cancellation request", parsed.error.issues);
  }

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare(
      `SELECT stripe_subscription_id, status, cancel_at_period_end, current_period_ends_at
       FROM coach_subscriptions WHERE coach_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      stripe_subscription_id: string | null;
      status: string;
      cancel_at_period_end: number;
      current_period_ends_at: string | null;
    }>();

  if (!sub) return new NextResponse(null, { status: 404 });
  if (!sub.stripe_subscription_id) {
    return apiError(409, "No paid subscription to cancel.", { code: "no_subscription" });
  }
  if (sub.status === "cancelled") {
    return apiError(409, "Subscription is already cancelled.", { code: "already_cancelled" });
  }
  if (sub.cancel_at_period_end === 1) {
    return apiError(409, "Subscription is already scheduled to cancel.", { code: "already_scheduled" });
  }

  const clientRow = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS n FROM coach_connections WHERE coach_id = ? AND status = 'active'")
    .bind(user.id)
    .first<{ n: number }>();
  const activeClients = clientRow?.n ?? 0;

  if (activeClients > 0 && parsed.data.acknowledgeClients !== true) {
    return apiError(409, "You must acknowledge the impact on your active clients.", {
      code:  "acknowledge_required",
      extra: { activeClients },
    });
  }

  // Reason first — abort before Stripe on a failed write.
  try {
    await recordCancellationReason(env.DB_AUDIT, {
      userId:    user.id,
      kind:      "coach",
      reason:    parsed.data.reason,
      details:   parsed.data.details ?? null,
      ip:        req.headers.get("cf-connecting-ip"),
      userAgent: req.headers.get("user-agent"),
    });
  } catch (err) {
    log.error("reason_write_failed", { err });
    return serverError("Could not record your cancellation. Please try again.");
  }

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

    track(env, "subscription_cancel_requested", {
      userId:   user.id,
      coachId:  user.id,
      metadata: { reason: parsed.data.reason, activeClients: String(activeClients) },
    });

    return NextResponse.json({ ok: true, endsAt, activeClients });
  } catch (err) {
    log.error("stripe_cancel_failed", { err });
    return serverError("Could not cancel your subscription. Please try again.");
  }
}
