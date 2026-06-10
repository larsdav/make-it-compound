/**
 * POST /api/stripe/resume
 *
 * Clears `pause_collection` on a paused subscription so billing (and app
 * access, via the webhook → `gateForApp`) resumes immediately. The billing
 * settings page shows the Resume button while local status is `paused` —
 * that page is always reachable even when gated.
 *
 * 200: { ok: true }
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getStripe } from "@/lib/stripe";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { insertAuditRowWithEnv } from "@/lib/audit-core";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.stripe.resume" });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT stripe_subscription_id, status FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ stripe_subscription_id: string | null; status: string }>();

  if (!sub?.stripe_subscription_id) {
    return apiError(409, "No subscription to resume.", { code: "no_subscription" });
  }
  if (sub.status !== "paused") {
    return apiError(409, "Subscription is not paused.", { code: "not_paused" });
  }

  let stripe: ReturnType<typeof getStripe>;
  try {
    stripe = getStripe();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    // Empty string is Stripe's documented "clear this field" sentinel.
    await stripe.subscriptions.update(sub.stripe_subscription_id, {
      pause_collection: "",
    });
  } catch (err) {
    log.error("stripe_resume_failed", { err });
    return serverError("Could not resume your subscription. Please try again.");
  }

  try {
    await insertAuditRowWithEnv(env.DB_AUDIT, {
      userId:       user.id,
      action:       "subscription.resumed",
      resourceType: "subscription",
      resourceId:   user.id,
      success:      true,
      metadata:     {},
      ip:           req.headers.get("cf-connecting-ip"),
      userAgent:    req.headers.get("user-agent"),
    });
  } catch (err) {
    log.error("resume_audit_failed", { err });
  }
  track(env, "subscription_resumed", { userId: user.id });

  return NextResponse.json({ ok: true });
}
