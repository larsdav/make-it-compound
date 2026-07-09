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
import { trackedSend, emailChrome, emailBtn } from "@/lib/email";
import { SITE_URL } from "@/lib/constants";
import { enrollCoachNurtureLead } from "@/lib/marketing/nurture";
import { track } from "@/lib/analytics/track";
import type { AnalyticsEngineDataset, D1Database, KVNamespace } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.subscribe" });

/** Email-gated lead magnets (growth WS-11). Slug → public file + email title.
 *  The file URL itself stays public (soft gate); the schema allowlists slugs. */
const GATED_RESOURCES: Record<string, { file: string; title: string }> = {
  "family-budget-starter-kit": {
    file:  "/resources/Make_It_Compound_Family_Budget_Starter_Kit.xlsx",
    title: "Family Budget Starter Kit",
  },
};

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

  const { email, firstName, audience, signupSource, captchaToken, resource } = parsed.data;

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

  // Coach-toolkit leads additionally enroll in the 5-email nurture drip
  // (coach_nurture_enrollments on compound-audit; sent by the consumer
  // worker's daily cron — see lib/marketing/nurture.ts). BEST-EFFORT: a
  // bookkeeping failure must never fail the capture. Idempotent — re-signup
  // of an existing lead (incl. unsubscribed/completed) never re-enrolls.
  if (signupSource === "coach-toolkit") {
    try {
      const auditDb = (env as unknown as { DB_AUDIT?: D1Database }).DB_AUDIT;
      if (auditDb) {
        await enrollCoachNurtureLead(auditDb, { email, firstName });
      } else {
        log.warn("coach_nurture_enroll_skipped", { reason: "no DB_AUDIT binding" });
      }
    } catch (err) {
      log.warn("coach_nurture_enroll_failed", { err });
    }
  }

  // Gated-resource delivery (growth WS-11): email the download link — so the
  // address is real and the copy survives their inbox — and ALSO return it for
  // the immediate in-page link (a soft gate: capture is the point, not DRM).
  // Best-effort — a send failure must never fail the capture; the contact is
  // already in the audience. trackedSend suppresses itself on deployed dev.
  const gated = resource ? GATED_RESOURCES[resource] : undefined;
  if (gated) {
    const downloadUrl = `${SITE_URL}${gated.file}`;
    try {
      await trackedSend({
        to:      email,
        subject: `Your ${gated.title} is inside`,
        html: emailChrome(
          `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">Your ${gated.title}</h1>
          <p style="margin:0 0 22px;font-size:15px;color:#5B7567;line-height:1.65">
            Here's the download you asked for — open it in Excel or Google Sheets and make it yours. When the spreadsheet starts feeling like homework, Compound does this automatically.
          </p>
          <div style="text-align:center">${emailBtn(downloadUrl, "Download the kit →", "gold")}</div>`,
        ).trim(),
      });
    } catch (err) {
      log.warn("gated_resource_email_failed", { resource, err });
    }
    return NextResponse.json({ success: true, downloadUrl });
  }

  return NextResponse.json({ success: true });
}
