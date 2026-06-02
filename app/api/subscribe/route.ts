import { NextRequest, NextResponse } from "next/server";
import { validateBody } from "@/lib/validate";
import { subscribeRequestSchema } from "@/schemas/api";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request";
import { apiError, rateLimited } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.subscribe" });

/**
 * POST /api/subscribe — intentionally PUBLIC (newsletter capture from the
 * marketing homepage). Auth is N/A; we rate-limit per IP and per email so
 * scrapers can't spam ConvertKit's API on our dime.
 *
 * Uses the CK Tags API (POST /v3/tags/:id/subscribe) which creates-or-updates
 * the subscriber AND applies the audience tag in one call. The tag ID is
 * chosen by the `audience` field so coaches and consumers land in separate
 * segments from the very first touch.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIp(request.headers);
  // 10 requests per IP per 15 minutes — generous for a real user, kills bots.
  const ipLimit = rateLimit(`subscribe:ip:${ip}`, 10, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((ipLimit.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  const parsed = await validateBody(request, subscribeRequestSchema);
  if (!parsed.ok) return parsed.response;

  const { email, firstName, audience, signupSource } = parsed.data;

  // Per-email limit — stops an attacker from churning through the same
  // address (e.g. trying to flood a victim's inbox via ConvertKit).
  const emailLimit = rateLimit(`subscribe:email:${email.toLowerCase()}`, 3, 60 * 60 * 1000);
  if (!emailLimit.allowed) {
    // Pretend success — don't leak that the rate limit triggered.
    return NextResponse.json({ ok: true });
  }

  const apiKey = process.env.CONVERTKIT_API_KEY;
  const tagId  = audience === "coach"
    ? process.env.CONVERTKIT_TAG_ID_AUDIENCE_COACH
    : process.env.CONVERTKIT_TAG_ID_AUDIENCE_CONSUMER;

  if (!apiKey || !tagId) {
    log.error("convertkit_unconfigured", { audience });
    return apiError(503, "Service temporarily unavailable", { code: "unconfigured" });
  }

  const ckRes = await fetch(
    `https://api.convertkit.com/v3/tags/${tagId}/subscribe`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key:    apiKey,
        email,
        first_name: firstName ?? "",
        ...(signupSource && { fields: { signup_source: signupSource } }),
      }),
    }
  );

  if (!ckRes.ok) {
    // Log only the status code — not the response body which may contain
    // API-internal details or reflect user input back.
    log.error("convertkit_upstream_failed", { status: ckRes.status });
    return apiError(502, "Subscription failed, please try again", { code: "upstream_failed" });
  }

  return NextResponse.json({ success: true });
}
