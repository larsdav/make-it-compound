/**
 * GET /api/health — gated uptime probe (with full status body)
 * HEAD /api/health — same auth + probe but no body (UptimeRobot-friendly)
 *
 * Auth: requires EITHER
 *   • `x-health-token: <HEALTH_CHECK_SECRET>` header, or
 *   • `Authorization: Bearer <HEALTH_CHECK_SECRET>` header
 *
 * The Bearer form exists because UptimeRobot's free plan supports
 * Bearer auth + HEAD method but NOT arbitrary custom headers + GET.
 * Both header schemes are checked in constant time against the same
 * secret. Any other request — including no token, wrong token, or
 * missing env config — returns 404 with no body. We deliberately
 * avoid 401/403 so probes cannot confirm the endpoint exists or that
 * the secret is the blocking factor.
 *
 * Rate limit: 10 requests / minute / IP at the application layer, on top
 * of any Cloudflare rate limiting configured for the route. Excess
 * requests get 429.
 *
 * GET success body:
 *   { status: "ok",       timestamp: "2026-05-17T…Z" }   200
 *   { status: "degraded", timestamp: "2026-05-17T…Z" }   503
 *
 * HEAD: same status codes, no body.
 *
 * No environment-variable status, version, database name, or error
 * message is ever returned. Failures are logged server-side only.
 */

import { NextResponse, type NextRequest } from "next/server";
import type { D1Database } from "@cloudflare/workers-types";
import { timingSafeEqual } from "node:crypto";
import { rateLimit } from "@/lib/rate-limit";
import { getEnvAsync } from "@/lib/cf-context";
import { CacheService } from "@/lib/db";
import { logger } from "@/lib/log";
import { allLedgerShards } from "@/lib/db/ledger";

const log = logger.child({ module: "api.health" });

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

/** Resolve the presented token from either `x-health-token` (preferred)
 *  or `Authorization: Bearer <token>` (UptimeRobot free-tier shape). */
function extractToken(req: NextRequest): string | null {
  const direct = req.headers.get("x-health-token");
  if (direct) return direct;
  const auth = req.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "");
  return null;
}

/**
 * Run the storage probe shared by GET + HEAD. Returns the HTTP status
 * code to emit. Logs reasons server-side; never throws to the caller.
 */
async function runProbe(): Promise<200 | 503> {
  try {
    const env = await getEnvAsync();
    const cache = new CacheService(env.KV_CACHE);
    await cache.set(CacheService.healthMetadataKey(), { ts: Date.now() }, 60);
    const kvRead = await cache.get<{ ts: number }>(CacheService.healthMetadataKey());
    if (!kvRead) {
      log.error("storage_probe_degraded", { component: "kv" });
      return 503;
    }

    // Ping EVERY D1 database, not just core — a partial outage (ledger,
    // sessions, notifs, audit, cache down) must surface as degraded so the
    // uptime monitor can't stay green while a subsystem is broken. A missing
    // binding in some env is skipped rather than failing the probe.
    const ledgerShards = allLedgerShards(env).map((db, i) => ({
      name: i === 0 ? "ledger" : `ledger${i}`,
      db: db as D1Database | undefined,
    }));
    const dbs: Array<{ name: string; db: D1Database | undefined }> = [
      { name: "core",     db: env.DB_CORE },
      ...ledgerShards,
      { name: "sessions", db: env.DB_SESSIONS },
      { name: "notifs",   db: env.DB_NOTIFS },
      { name: "audit",    db: env.DB_AUDIT },
      { name: "cache",    db: env.DB_CACHE },
    ];
    for (const { name, db } of dbs) {
      if (!db) continue;
      const row = await db.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      if (row?.ok !== 1) {
        log.error("storage_probe_degraded", { component: name });
        return 503;
      }
    }
    return 200;
  } catch (err) {
    log.error("probe_threw", { err });
    return 503;
  }
}

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

/** Shared rate-limit + auth gate. Returns a NextResponse to short-circuit
 *  with, or null when the request is authorised. */
function gateRequest(req: NextRequest): NextResponse | null {
  const ip = getIp(req);
  const limit = rateLimit(`health:ip:${ip}`, HEALTH_RATE_LIMIT_MAX, HEALTH_RATE_LIMIT_WINDOW_MS);
  if (!limit.allowed) {
    return new NextResponse(null, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1000)) },
    });
  }
  if (!tokenMatches(extractToken(req))) return notFound();
  return null;
}

export async function GET(req: NextRequest) {
  const gate = gateRequest(req);
  if (gate) return gate;
  const status = await runProbe();
  return NextResponse.json(
    { status: status === 200 ? "ok" : "degraded", timestamp: new Date().toISOString() },
    { status },
  );
}

export async function HEAD(req: NextRequest) {
  const gate = gateRequest(req);
  if (gate) return gate;
  const status = await runProbe();
  // HEAD response must have no body. The status code carries the signal.
  return new NextResponse(null, { status });
}
