/**
 * POST /api/billing/pause
 *
 * The cancel flow's save-offer: pause for 1–3 months instead of cancelling.
 *
 * Implementation note — the billing provider pauses the subscription with a
 * `resumesAt` timestamp; no invoices are generated while paused and billing
 * auto-resumes at `resumesAt` (Paddle has a native paused status). Our webhook
 * maps the provider's paused state to the local `paused` status so
 * `gateForApp` suspends access for the unpaid window ("pause and keep your
 * data" — data is retained, Plaid items are NOT revoked, access resumes on
 * unpause).
 *
 * Body: { months: 1 | 2 | 3 }
 * 200:  { ok: true, resumesAt: string }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { storeBilledGuard } from "@/lib/billing/store-billed-guard";
import { getEnvAsync } from "@/lib/cf-context";
import { getBillingProvider, providerErrorFields } from "@/lib/billing";
import { apiError, badRequest, unauthorized, serverError } from "@/lib/api-error";
import { insertAuditRowWithEnv } from "@/lib/audit-core";
import { track } from "@/lib/analytics/track";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.billing.pause" });

const pauseInputSchema = z.object({
  months: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Store-billed rows (0149) are managed in the app store, not via Paddle.
  const storeBilled = await storeBilledGuard(user.id);
  if (storeBilled) return storeBilled;

  const parsed = pauseInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest("Invalid pause request", parsed.error.issues);
  }

  const env = await getEnvAsync();
  const sub = await env.DB_CORE
    .prepare(
      `SELECT billing_subscription_ref, status, cancel_at_period_end
       FROM subscriptions WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{ billing_subscription_ref: string | null; status: string; cancel_at_period_end: number }>();

  if (!sub?.billing_subscription_ref) {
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

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch {
    return apiError(503, "Billing not configured", { code: "billing_unconfigured" });
  }

  try {
    await provider.pauseCollection(sub.billing_subscription_ref, resumesAt);
  } catch (err) {
    log.error("billing_pause_failed", { err, ...providerErrorFields(err) });
    return serverError("Could not pause your subscription. Please try again.");
  }

  // Audit + analytics — best-effort once the provider has accepted the pause.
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
