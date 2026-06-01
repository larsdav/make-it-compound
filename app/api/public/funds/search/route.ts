/**
 * GET /api/public/funds/search?q=<query>
 *
 * Anonymous fund/ETF/stock typeahead for the marketing-site retirement
 * calculator. Read-only — never inserts placeholder rows and never calls
 * Yahoo/FMP live, because anonymous traffic must not be able to spend our
 * market-data budget or pollute the fund_metrics cache.
 *
 * If a symbol isn't cached yet, the response is empty for that term; the
 * marketing UI nudges the user to sign up so a logged-in upsertHolding
 * can queue the placeholder.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { searchCachedSymbols } from "@/lib/funds/intelligence";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request";
import { forbidden, badRequest, rateLimited } from "@/lib/api-error";

const QuerySchema = z.object({
  q: z.string().min(1).max(50),
});

// Block obvious automated traffic. Real browsers send a `Mozilla/...`
// UA; scrapers tend to leak their tool name. Keeps the cheap path cheap
// without blocking accessibility tools.
// `bot`/`spider`/`crawler` match as substrings (e.g. "Googlebot") — common
// scraper suffixes don't sit on word boundaries. Tool-name tokens use
// boundaries since "curl" / "wget" can appear inside unrelated product
// names and we don't want to block them spuriously.
const BOT_UA = /\b(curl|wget|python-requests|httpx|scrapy)\b|bot|spider|crawler/i;

export async function GET(req: NextRequest) {
  const ua = req.headers.get("user-agent") ?? "";
  if (!ua || BOT_UA.test(ua)) return forbidden();

  const ip = getClientIp(req.headers);
  const env = await getEnvAsync();
  const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;

  // Two layers: short-window burst protection + daily budget. KV-backed when
  // available so an anonymous scraper can't multiply the cap across edge
  // isolates; falls back to per-isolate in dev.
  const burst = kvBinding
    ? await rateLimitKv(kvBinding, `pub-funds-search:burst:${ip}`, 10, 60_000)
    : rateLimit(`pub-funds-search:burst:${ip}`, 10, 60_000);
  if (!burst.allowed) {
    return rateLimited(Math.max(1, Math.ceil((burst.resetAt - Date.now()) / 1000)));
  }
  const daily = kvBinding
    ? await rateLimitKv(kvBinding, `pub-funds-search:daily:${ip}`, 100, 24 * 60 * 60 * 1000)
    : rateLimit(`pub-funds-search:daily:${ip}`, 100, 24 * 60 * 60 * 1000);
  if (!daily.allowed) {
    return rateLimited(Math.max(1, Math.ceil((daily.resetAt - Date.now()) / 1000)));
  }

  const parsed = QuerySchema.safeParse({ q: req.nextUrl.searchParams.get("q") ?? "" });
  if (!parsed.success) {
    return badRequest("invalid_request", parsed.error.issues);
  }

  const cached = await searchCachedSymbols(parsed.data.q, env, 10);

  return NextResponse.json({
    cacheOnly: true,
    results: cached.map((r) => ({
      symbol:           r.symbol,
      name:             r.name,
      assetType:        r.assetType,
      latestPriceCents: r.latestPriceCents,
      cagr10yBps:       r.cagr10yBps,
      stdev10yBps:      r.stdev10yBps,
      fetchStatus:      r.fetchStatus,
    })),
  });
}
