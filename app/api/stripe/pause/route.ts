/**
 * POST /api/stripe/pause
 *
 * The cancel flow's save-offer: pause for 1–3 months instead of cancelling.
 *
 * Implementation note — pause_collection, NOT a Subscription Schedule.
 * Stripe's documented mechanism for pausing an existing subscription is
 * `pause_collection` with a `resumes_at` timestamp; a Subscription Schedule
 * would require releasing the live subscription into a schedule and
 * rebuilding phases, which can silently reset trial/period anchors. With
 * `behavior: "void"` no invoices are generated while paused, the
 * subscription stays `active` in Stripe, and Stripe auto-resumes billing at
 * `resumes_at`. Our webhook maps a set `pause_collection` to the local
 * `paused` status so `gateForApp` suspends access for the unpaid window
 * ("pause and keep your data" — data is retained, Plaid items are NOT
 * revoked, access resumes on unpause).
 *
 * Body: { months: 1 | 2 | 3 }
 * 200:  { ok: true, resumesAt: string }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { apiError, badRequest, unauthorized, serverError } from "@/lib/api-error";
import { insertAuditRowWithEnv } from "@/lib/audit-core";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.stripe.pause" });

const pauseInputSchema = z.object({
  months: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = pauseInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest("Invalid pause request", parsed.error.issues);
  }

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare(
      `SELECT stripe_subscription_id, status, cancel_at_period_end
       FROM subscriptions WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{ stripe_subscription_id: string | null; status: string; cancel_at_period_end: number }>();

  if (!sub?.stripe_subscription_id) {
    return apiError(409, "No active subscription to pause.", { code: "no_subscription" });
  }
  if (sub.status === "cancelled") {
    return apiError(409, "Subscription is already cancelled.", { code: "already_cancelled" });
  }
  if (sub.status === "paused") {
    return apiError(409, "Subscription is already paused.", { code: "already_paused" });
  }

  const resumesAt = new Date();
  resumesAt.setUTCMonth(resumesAt.getUTCMonth() + parsed.data.months);
  const resumesAtSec = Math.floor(resumesAt.getTime() / 1000);

  let stripe: ReturnType<typeof getStripe>;
  try {
    stripe = getStripe();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    await stripe.subscriptions.update(sub.stripe_subscription_id, {
      pause_collection: { behavior: "void", resumes_at: resumesAtSec },
      // Accepting the pause supersedes any scheduled cancel.
      cancel_at_period_end: false,
    });
  } catch (err) {
    log.error("stripe_pause_failed", { err });
    return serverError("Could not pause your subscription. Please try again.");
  }

  // Audit + analytics — best-effort once Stripe has accepted the pause.
  try {
    await insertAuditRowWithEnv(env.DB_AUDIT, {
      userId:       user.id,
      action:       "subscription.paused",
      resourceType: "subscription",
      resourceId:   user.id,
      success:      true,
      metadata:     { months: parsed.data.months, resumesAt: resumesAt.toISOString() },
      ip:           req.headers.get("cf-connecting-ip"),
      userAgent:    req.headers.get("user-agent"),
    });
  } catch (err) {
    log.error("pause_audit_failed", { err });
  }
  track(env, "subscription_paused", { userId: user.id, metadata: { months: String(parsed.data.months) } });

  return NextResponse.json({ ok: true, resumesAt: resumesAt.toISOString() });
}
