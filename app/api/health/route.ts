/**
 * GET /api/health — gated uptime probe
 *
 * Auth: requires `x-health-token` header matching HEALTH_CHECK_SECRET.
 * Any other request — including no token, wrong token, or missing env
 * config — returns 404 with no body. We deliberately avoid 401/403 so
 * probes cannot confirm the endpoint exists or that the secret is the
 * blocking factor.
 *
 * Rate limit: 10 requests / minute / IP at the application layer, on top
 * of any Cloudflare rate limiting configured for the route. Excess
 * requests get 429.
 *
 * Success body:
 *   { status: "ok",       timestamp: "2026-05-17T…Z" }   200
 *   { status: "degraded", timestamp: "2026-05-17T…Z" }   503
 *
 * No environment-variable status, version, database name, or error
 * message is ever returned. Failures are logged server-side only.
 */

import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { rateLimit } from "@/lib/rate-limit";
import { getEnvAsync } from "@/lib/cf-context";
import { CacheService } from "@/lib/db";

const HEALTH_RATE_LIMIT_MAX        = 10;
const HEALTH_RATE_LIMIT_WINDOW_MS  = 60_000;

/**
 * Build a fresh 404 with empty body per request. We don't cache a module-level
 * constant because a NextResponse body is a one-shot ReadableStream — reusing
 * one across requests leaves it in an already-consumed state.
 */
function notFound(): NextResponse {
  return new NextResponse(null, { status: 404 });
}

/**
 * Constant-time token comparison.
 *
 *   • Different-length inputs return false immediately. Length leaks but
 *     content does not — this is acceptable since the secret length is fixed.
 *   • timingSafeEqual rejects unequal-length Buffers, so we pad to equal length.
 *   • Reads HEALTH_CHECK_SECRET at call time so rotating it doesn't require
 *     a redeploy of the route module.
 */
function tokenMatches(headerValue: string | null): boolean {
  const expected = process.env.HEALTH_CHECK_SECRET;
  if (!expected) return false;          // fail closed if env not configured
  if (!headerValue) return false;
  if (headerValue.length !== expected.length) return false;

  try {
    return timingSafeEqual(Buffer.from(headerValue), Buffer.from(expected));
  } catch {
    return false;
  }
}

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export async function GET(req: NextRequest) {
  // ── Rate limit (defense in depth on top of Cloudflare) ─────────────────────
  // Per-IP — the same rate-limit store used by auth endpoints. Run BEFORE
  // token validation so a flood of invalid attempts can't burn CPU.
  const ip = getIp(req);
  const limit = rateLimit(`health:ip:${ip}`, HEALTH_RATE_LIMIT_MAX, HEALTH_RATE_LIMIT_WINDOW_MS);
  if (!limit.allowed) {
    return new NextResponse(null, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1000)) },
    });
  }

  // ── Token gate ─────────────────────────────────────────────────────────────
  // Missing or wrong → 404 with no body. We deliberately do not 401/403.
  if (!tokenMatches(req.headers.get("x-health-token"))) {
    return notFound();
  }

  // ── Storage probe ──────────────────────────────────────────────────────────
  // Touch both KV and D1 so the health signal covers the actual storage stack.
  // Failures log server-side; the body stays bare.
  try {
    const env = await getEnvAsync();
    const cache = new CacheService(env.KV_CACHE);

    // KV write+read round-trip on a dedicated key (single op via existing get).
    await cache.set(CacheService.healthMetadataKey(), { ts: Date.now() }, 60);
    const kvRead = await cache.get<{ ts: number }>(CacheService.healthMetadataKey());

    // D1 round-trip against the lightest table — no UUID lookup needed.
    const d1Row = await env.DB_CORE.prepare("SELECT 1 AS ok").first<{ ok: number }>();

    if (!kvRead || d1Row?.ok !== 1) {
      console.error("[health] storage probe degraded");
      return NextResponse.json(
        { status: "degraded", timestamp: new Date().toISOString() },
        { status: 503 },
      );
    }

    return NextResponse.json(
      { status: "ok", timestamp: new Date().toISOString() },
      { status: 200 },
    );
  } catch (err) {
    console.error("[health] probe threw:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { status: "degraded", timestamp: new Date().toISOString() },
      { status: 503 },
    );
  }
}
