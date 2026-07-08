/**
 * POST /api/plaid/refresh-balance
 *
 * Body: { itemId: string }   — the plaid_items.item_id (NOT the row id)
 *
 * On-demand balance refresh. Hits Plaid /accounts/balance/get and updates
 * accounts.current_balance_cents + balance_updated_at for the user's rows.
 *
 * This is the ONLY place in the app that fetches balances from Plaid.
 * Every page render reads from the cached cents columns.
 *
 * COST CONTAINMENT — Plaid charges $0.12 per successful balance refresh
 * call. Four layers protect against runaway spend:
 *
 *   1. IP rate limit: 5 calls/minute. Mash-the-button defense.
 *   2. Per-user daily cap (PLAID_REFRESH_DAILY_PER_USER, default 10).
 *      Each authenticated user can trigger N refreshes per 24h regardless
 *      of how many devices they sign in from. Evaluated LAST (after the
 *      cooldown + global breaker) so it is only consumed on the path that
 *      actually calls Plaid — a cooldown cache-hit or a breaker trip makes
 *      no billable call and must not burn the user's quota.
 *   3. Per-Item cooldown (PLAID_REFRESH_COOLDOWN_MIN, default 5). If the
 *      Item's balances were refreshed within the cooldown window, we
 *      RETURN SUCCESS WITHOUT calling Plaid — the user sees up-to-date
 *      data but we don't pay for a redundant fetch. This is the single
 *      biggest cost saver because users tend to retry quickly.
 *   4. Global daily circuit breaker (PLAID_REFRESH_DAILY_GLOBAL_USD,
 *      default $5). Increments a KV counter per successful Plaid call;
 *      when the day's projected cost exceeds the ceiling, returns 503
 *      to ALL users until the next UTC midnight. Hard guard against a
 *      regression that loops or a malicious user spraying refreshes.
 *
 * Cost math at defaults: 1 cooldown skip removes one $0.12 call. With
 * cooldown=5 min, an active user mashing refresh costs at most $0.12 per
 * 5 min per Item. Per-user 24h cap caps at $1.20/user/day. Global ceiling
 * caps at $5/day total — call admin if this trips so the cap can be
 * raised or the loop fixed.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { refreshAccountBalances } from "@/lib/plaid/sync";
import { classifyPlaidError } from "@/lib/plaid";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.plaid.refresh-balance" });
import { apiError, unauthorized, rateLimited } from "@/lib/api-error";

const schema = z.object({
  itemId: z.string().min(1).max(200),
});

const COOLDOWN_DEFAULT_MIN     = 5;
const PER_USER_DAILY_DEFAULT   = 10;
const GLOBAL_DAILY_USD_DEFAULT = 5;
const PER_CALL_COST_USD        = 0.12;

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

/** Today's UTC date in YYYY-MM-DD — used as the KV key suffix so the
 *  global counter rolls over at UTC midnight. */
function utcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // KV binding (cross-isolate). When present, the IP + per-user limits use
  // it so an attacker can't get N× the cap by spreading requests across edge
  // locations — these gates protect a paid $0.12 Plaid call. Falls back to
  // the per-isolate limiter in dev where KV may be unbound.
  const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;

  // Layer 1 — IP rate limit (button-mash defense).
  const ipLimit = kvBinding
    ? await rateLimitKv(kvBinding, `plaid-refresh:ip:${getIp(req)}`, 5, 60_000)
    : rateLimit(`plaid-refresh:ip:${getIp(req)}`, 5, 60_000);
  if (!ipLimit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((ipLimit.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many refresh attempts. Try again in a minute.");
  }

  const parsed = await validateBody(req, schema);
  if (!parsed.ok) return parsed.response;
  const { itemId } = parsed.data;

  // Ownership check — confirm this Plaid item belongs to the calling user.
  // Also pull the local PK so we can scope the cooldown query.
  const item = await env.DB_CORE
    .prepare("SELECT id, user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(itemId)
    .first<{ id: string; user_id: string }>();

  if (!item || item.user_id !== user.id) {
    // 404 not 403 — same anti-enumeration posture as the rest of the app.
    return new NextResponse(null, { status: 404 });
  }

  // Layer 3 — per-Item cooldown. If the most recently updated account on
  // this Item is younger than the cooldown window, skip Plaid entirely.
  // We treat that as a successful refresh from the user's POV — they
  // already have the latest data and Plaid doesn't bill us.
  const cooldownMin = envInt("PLAID_REFRESH_COOLDOWN_MIN", COOLDOWN_DEFAULT_MIN);
  const cooldownThreshold = new Date(Date.now() - cooldownMin * 60_000).toISOString();
  const stillFresh = await env.DB_CORE
    .prepare(
      "SELECT COUNT(*) AS n FROM accounts " +
      "WHERE plaid_item_id = ? AND user_id = ? AND balance_updated_at > ?",
    )
    .bind(item.id, user.id, cooldownThreshold)
    .first<{ n: number }>();
  if ((stillFresh?.n ?? 0) > 0) {
    return NextResponse.json({
      ok:           true,
      accountsUpdated: 0,
      skipped:      "cooldown",
      message:      `Balances refreshed within the last ${cooldownMin} min — showing latest.`,
    });
  }

  // Layer 4 — global daily circuit breaker. Refuse new Plaid calls once
  // today's running spend exceeds the configured ceiling. Counter is in
  // KV (atomic-ish across workers) keyed by UTC date. Skipped silently
  // when KV is unavailable in local dev.
  const globalCapUsd = envFloat("PLAID_REFRESH_DAILY_GLOBAL_USD", GLOBAL_DAILY_USD_DEFAULT);
  const globalCapCalls = Math.floor(globalCapUsd / PER_CALL_COST_USD);
  let kv: { get: (k: string) => Promise<string | null>; put: (k: string, v: string, opts?: { expirationTtl?: number }) => Promise<void> } | undefined;
  try {
    kv = (env as unknown as { KV_CACHE?: typeof kv }).KV_CACHE;
  } catch { /* dev fallback */ }
  if (kv) {
    const counterKey = `plaid-refresh:global:${utcDateKey()}`;
    const current = parseInt((await kv.get(counterKey)) ?? "0", 10) || 0;
    if (current >= globalCapCalls) {
      log.warn("global_daily_cap_hit", { current, cap: globalCapCalls, capUsd: globalCapUsd });
      return apiError(
        503,
        "Refresh is temporarily disabled. Cached balances are still accurate — they update automatically when transactions sync.",
        { code: "global_daily_cap", headers: { "Retry-After": "3600" } },
      );
    }
  }

  // Layer 2 — per-user daily cap. Evaluated LAST, only on the path that
  // actually calls Plaid. The cooldown skip (Layer 3) and the global breaker
  // (Layer 4) both return WITHOUT a billable call, and rateLimit(Kv) consumes a
  // token on every invocation — so checking the cap earlier burned a user's
  // whole daily quota on cache-hits/breaker-trips that cost nothing. Consuming
  // it here ties the 10/day quota to real $0.12 Plaid calls.
  const perUserCap = envInt("PLAID_REFRESH_DAILY_PER_USER", PER_USER_DAILY_DEFAULT);
  const userLimit = kvBinding
    ? await rateLimitKv(kvBinding, `plaid-refresh:user:${user.id}`, perUserCap, 24 * 60 * 60 * 1000)
    : rateLimit(`plaid-refresh:user:${user.id}`, perUserCap, 24 * 60 * 60 * 1000);
  if (!userLimit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((userLimit.resetAt - Date.now()) / 1000));
    return apiError(
      429,
      `You've used today's ${perUserCap} balance refreshes. Cached balances are still accurate — they refresh automatically when transactions sync.`,
      { code: "user_daily_cap", headers: { "Retry-After": String(retryAfter) } },
    );
  }

  // All gates passed — call Plaid.
  try {
    const result = await refreshAccountBalances(itemId);

    // Bump the global counter only on success. 25h TTL gives a 1h overlap
    // around midnight UTC so a clock-skew doesn't briefly clear the count.
    if (kv) {
      const counterKey = `plaid-refresh:global:${utcDateKey()}`;
      const next = (parseInt((await kv.get(counterKey)) ?? "0", 10) || 0) + 1;
      await kv.put(counterKey, String(next), { expirationTtl: 25 * 60 * 60 });
    }

    return NextResponse.json({ ok: true, accountsUpdated: result.accountsUpdated });
  } catch (err) {
    const info = classifyPlaidError(err);
    return apiError(
      info.category === "needs_reauth" ? 409 : 500,
      info.userMessage,
      { code: info.errorCode },
    );
  }
}
