/**
 * GET /api/funds/search?q=<query>
 *
 * Fund/ETF/stock typeahead.
 *
 * Strategy:
 *   1. Read cached hits from `fund_metrics` first.
 *   2. If FMP_API_KEY is set AND the cache returned <5 hits, fall back
 *      to the live FMP /search endpoint and persist any new symbols as
 *      placeholders (priority=1 since they were user-requested).
 *
 * Auth: any signed-in user. Rate-limit per-user 30/min so we don't blow
 * the FMP free-tier budget through repeated searches.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { searchCachedSymbols, type FundMetricsRow } from "@/lib/funds/intelligence";
import { searchSymbols } from "@/lib/funds/fmp";
import { rateLimit } from "@/lib/rate-limit";

const QuerySchema = z.object({
  q: z.string().min(1).max(50),
});

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rl = rateLimit(`funds-search:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
    });
  }

  const parsed = QuerySchema.safeParse({ q: req.nextUrl.searchParams.get("q") ?? "" });
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const env = await getEnvAsync();
  const cached = await searchCachedSymbols(parsed.data.q, env, 10);

  // If the cache has enough hits, return them immediately.
  if (cached.length >= 5) {
    return NextResponse.json({ results: cached.map(toClient) });
  }

  // Cache cold for this query — ask Yahoo /search for fresh hits and
  // merge them into the results. We do NOT insert placeholder rows for
  // search hits — that would spam fund_metrics with rows for every
  // symbol a user glances at. Placeholders are only created when the
  // user actually picks a symbol and saves a holding (upsertHolding).
  const liveHits = await searchSymbols(parsed.data.q, env, 10);
  const seen = new Set(cached.map((c) => c.symbol));
  const merged = [...cached.map(toClient)];
  for (const h of liveHits) {
    if (seen.has(h.symbol)) continue;
    merged.push({
      symbol: h.symbol,
      name: h.name,
      assetType: h.type ?? null,
      exchange: h.exchange ?? null,
      latestPriceCents: null,
      cagr10yBps: null,
      stdev10yBps: null,
      fetchStatus: "pending",
    });
  }

  return NextResponse.json({ results: merged.slice(0, 10) });
}

function toClient(r: FundMetricsRow) {
  return {
    symbol: r.symbol,
    name: r.name,
    assetType: r.assetType,
    exchange: r.exchange,
    latestPriceCents: r.latestPriceCents,
    cagr10yBps: r.cagr10yBps,
    stdev10yBps: r.stdev10yBps,
    fetchStatus: r.fetchStatus,
  };
}
