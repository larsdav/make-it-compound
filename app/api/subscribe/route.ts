/**
 * POST /api/subscribe — PUBLIC newsletter capture (re-enabled 2026-06-23).
 *
 * Backs the marketing-site newsletter signup form (footer, home page, the
 * /newsletter landing page, and the resources hub). It is intentionally
 * PUBLIC (no auth — visitors aren't signed in) so it is defended in depth:
 *   1. Cloudflare Turnstile — server-verified here (this is OUR route, not a
 *      Supabase auth call, so we redeem the token via lib/turnstile.ts).
 *   2. Per-IP rate limit  — 10 / 15 min (KV-backed across edge isolates).
 *   3. Per-email rate limit — 3 / 60 min (stops inbox-flooding a victim).
 *   4. An edge rate-limit rule in scripts/deploy-cf-security.mjs.
 *
 * Writes into Resend's marketing layer via lib/marketing/audience.ts: a
 * contact stamped with the `audience` ("consumer"|"coach") + `signup_source`
 * properties and opted into the Newsletter topic. Audience segmentation for
 * sends is built on the `audience` property in the Resend dashboard.
 *
 * The in-app newsletter toggle in Settings → Notifications is a SEPARATE path
 * (/api/notifications/preferences → lib/marketing/audience.ts) for signed-in
 * users.
 */

import { NextRequest, NextResponse } from "next/server";
import { validateBody } from "@/lib/validate";
import { subscribeRequestSchema } from "@/schemas/api";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, rateLimited } from "@/lib/api-error";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { subscribeToNewsletter } from "@/lib/marketing/audience";
import { track } from "@/lib/analytics/track";
import type { AnalyticsEngineDataset, KVNamespace } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.subscribe" });

export async function POST(request: NextRequest) {
  const ip = getClientIp(request.headers);
  const env = await getEnvAsync();
  const kvBinding = (env as unknown as { KV_CACHE?: KVNamespace }).KV_CACHE;
  const analytics = (env as unknown as { ANALYTICS?: AnalyticsEngineDataset }).ANALYTICS;

  // 10 requests per IP per 15 minutes — generous for a real user, kills bots.
  // KV-backed when available so the limit holds across edge isolates: this is
  // a public, unauthenticated endpoint that triggers a Resend contact write
  // (and downstream marketing mail), so the per-isolate limiter is too leaky here.
  // Falls back to per-isolate in dev where the binding is absent.
  const ipLimit = kvBinding
    ? await rateLimitKv(kvBinding, `subscribe:ip:${ip}`, 10, 15 * 60 * 1000)
    : rateLimit(`subscribe:ip:${ip}`, 10, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((ipLimit.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  const parsed = await validateBody(request, subscribeRequestSchema);
  if (!parsed.ok) return parsed.response;

  const { email, firstName, audience, signupSource, captchaToken } = parsed.data;

  // Verify the human-challenge token before doing anything that costs money or
  // sends mail. Fails closed in production when TURNSTILE_SECRET_KEY is set;
  // skips in dev / when no site key is configured (token === "dev").
  const captcha = await verifyTurnstileToken(captchaToken, process.env.TURNSTILE_SECRET_KEY, ip);
  if (!captcha.ok) {
    return apiError(400, captcha.error, { code: "captcha_failed" });
  }

  // Per-email limit — stops an attacker from churning through the same
  // address (e.g. trying to flood a victim's inbox via the marketing list).
  const emailLimit = kvBinding
    ? await rateLimitKv(kvBinding, `subscribe:email:${email.toLowerCase()}`, 3, 60 * 60 * 1000)
    : rateLimit(`subscribe:email:${email.toLowerCase()}`, 3, 60 * 60 * 1000);
  if (!emailLimit.allowed) {
    // Pretend success — don't leak that the rate limit triggered.
    return NextResponse.json({ success: true });
  }

  // Subscribe into Resend's marketing layer (contact + audience/source
  // properties + Newsletter topic opt-in). Best-effort — the helper no-ops in
  // dev (suppressed) and when the topic id isn't configured.
  const result = await subscribeToNewsletter({ email, firstName, audience, source: signupSource });

  if (result === "unconfigured") {
    log.error("resend_newsletter_unconfigured", { audience });
    return apiError(503, "Newsletter signup is temporarily unavailable. Please try again later.", { code: "unconfigured" });
  }
  if (result === "error") {
    return apiError(502, "Subscription failed, please try again.", { code: "upstream_failed" });
  }

  // "ok" (subscribed) or "suppressed" (dev) — both are user-success.
  // Anonymous product event — NEVER the email (PII). Audience + source only.
  track({ ANALYTICS: analytics }, "newsletter_subscribed", {
    metadata: { audience, source: signupSource ?? "unknown" },
  });

  return NextResponse.json({ success: true });
}
