/**
 * POST /api/subscribe — DISABLED (2026-06-05).
 *
 * This endpoint had NO caller anywhere in the app — there is no newsletter /
 * email-capture form on the site that posts to it. It was a live, public,
 * unauthenticated, email-triggering route (ConvertKit subscribe) with zero
 * usage = pure attack surface, so it's commented out rather than left exposed.
 *
 * With no exported HTTP method handler, requests to this path now return 405.
 *
 * To re-enable later: uncomment the handler below, and re-add the
 * `/api/subscribe` line to the rate-limit rule in scripts/deploy-cf-security.mjs
 * (search "newsletter subscribe"). The in-app newsletter toggle in
 * Settings → Notifications is a SEPARATE path (/api/notifications/preferences →
 * lib/convertkit.ts) and is unaffected by this.
 */

// Keeps this a valid (empty) ES module so Next's route-type validator is happy.
// No HTTP method handlers are exported, so all requests to /api/subscribe → 405.
export {};

// import { NextRequest, NextResponse } from "next/server";
// import { validateBody } from "@/lib/validate";
// import { subscribeRequestSchema } from "@/schemas/api";
// import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
// import { getClientIp } from "@/lib/request";
// import { getEnvAsync } from "@/lib/cf-context";
// import { apiError, rateLimited } from "@/lib/api-error";
// import { logger } from "@/lib/log";
//
// const log = logger.child({ module: "api.subscribe" });
//
// /**
//  * POST /api/subscribe — intentionally PUBLIC (newsletter capture from the
//  * marketing homepage). Auth is N/A; we rate-limit per IP and per email so
//  * scrapers can't spam ConvertKit's API on our dime.
//  *
//  * Uses the CK Tags API (POST /v3/tags/:id/subscribe) which creates-or-updates
//  * the subscriber AND applies the audience tag in one call. The tag ID is
//  * chosen by the `audience` field so coaches and consumers land in separate
//  * segments from the very first touch.
//  */
// export async function POST(request: NextRequest) {
//   const ip = getClientIp(request.headers);
//   const env = await getEnvAsync();
//   const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;
//
//   // 10 requests per IP per 15 minutes — generous for a real user, kills bots.
//   // KV-backed when available so the limit holds across edge isolates: this is
//   // a public, unauthenticated endpoint that triggers a ConvertKit subscribe
//   // (→ confirmation email), so the per-isolate limiter is too leaky here.
//   // Falls back to per-isolate in dev where the binding is absent.
//   const ipLimit = kvBinding
//     ? await rateLimitKv(kvBinding, `subscribe:ip:${ip}`, 10, 15 * 60 * 1000)
//     : rateLimit(`subscribe:ip:${ip}`, 10, 15 * 60 * 1000);
//   if (!ipLimit.allowed) {
//     const retryAfter = Math.max(1, Math.ceil((ipLimit.resetAt - Date.now()) / 1000));
//     return rateLimited(retryAfter);
//   }
//
//   const parsed = await validateBody(request, subscribeRequestSchema);
//   if (!parsed.ok) return parsed.response;
//
//   const { email, firstName, audience, signupSource } = parsed.data;
//
//   // Per-email limit — stops an attacker from churning through the same
//   // address (e.g. trying to flood a victim's inbox via ConvertKit).
//   const emailLimit = kvBinding
//     ? await rateLimitKv(kvBinding, `subscribe:email:${email.toLowerCase()}`, 3, 60 * 60 * 1000)
//     : rateLimit(`subscribe:email:${email.toLowerCase()}`, 3, 60 * 60 * 1000);
//   if (!emailLimit.allowed) {
//     // Pretend success — don't leak that the rate limit triggered.
//     return NextResponse.json({ ok: true });
//   }
//
//   const apiKey = process.env.CONVERTKIT_API_KEY;
//   const tagId  = audience === "coach"
//     ? process.env.CONVERTKIT_TAG_ID_AUDIENCE_COACH
//     : process.env.CONVERTKIT_TAG_ID_AUDIENCE_CONSUMER;
//
//   if (!apiKey || !tagId) {
//     log.error("convertkit_unconfigured", { audience });
//     return apiError(503, "Service temporarily unavailable", { code: "unconfigured" });
//   }
//
//   const ckRes = await fetch(
//     `https://api.convertkit.com/v3/tags/${tagId}/subscribe`,
//     {
//       method: "POST",
//       headers: { "Content-Type": "application/json" },
//       body: JSON.stringify({
//         api_key:    apiKey,
//         email,
//         first_name: firstName ?? "",
//         ...(signupSource && { fields: { signup_source: signupSource } }),
//       }),
//     }
//   );
//
//   if (!ckRes.ok) {
//     // Log only the status code — not the response body which may contain
//     // API-internal details or reflect user input back.
//     log.error("convertkit_upstream_failed", { status: ckRes.status });
//     return apiError(502, "Subscription failed, please try again", { code: "upstream_failed" });
//   }
//
//   return NextResponse.json({ success: true });
// }
