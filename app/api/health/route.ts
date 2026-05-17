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
import { createAdminClient } from "@/lib/supabase/admin";
import { rateLimit } from "@/lib/rate-limit";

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

  // ── Supabase probe ─────────────────────────────────────────────────────────
  // Single-row, single-column query against the dedicated health_check table.
  // Uses the service-role admin client so RLS doesn't block the read.
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("health_check")
      .select("id")
      .eq("id", 1)
      .single();

    if (error || data?.id !== 1) {
      // Log server-side only — never return the detail to the caller.
      console.error("[health] supabase probe failed:", error?.message ?? "no row returned");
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
    // Catches missing-env exceptions from createAdminClient and any unexpected
    // thrown error from the Supabase client. Logged server-side; body stays bare.
    console.error("[health] probe threw:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { status: "degraded", timestamp: new Date().toISOString() },
      { status: 503 },
    );
  }
}
