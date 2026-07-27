/**
 * POST /api/billing/resume
 *
 * Clears the pause on a paused subscription so billing (and app access, via
 * the webhook → `gateForApp`) resumes immediately. The billing settings page
 * shows the Resume button while local status is `paused` — that page is always
 * reachable even when gated.
 *
 * 200: { ok: true }
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { storeBilledGuard } from "@/lib/billing/store-billed-guard";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider, providerErrorFields } from "@/lib/billing";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { insertAuditRowWithEnv } from "@/lib/audit-core";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.resume" });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Store-billed rows (0149) are managed in the app store, not via Paddle.
  const storeBilled = await storeBilledGuard(user.id);
  if (storeBilled) return storeBilled;

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare("SELECT billing_subscription_ref, status FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ billing_subscription_ref: string | null; status: string }>();

  if (!sub?.billing_subscription_ref) {
    return apiError(409, "No subscription to resume.", { code: "no_subscription" });
  }
  if (sub.status !== "paused") {
    return apiError(409, "Subscription is not paused.", { code: "not_paused" });
  }

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    await provider.resumeCollection(sub.billing_subscription_ref);
  } catch (err) {
    log.error("billing_resume_failed", { err, ...providerErrorFields(err) });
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
