/**
 * GET /api/funds/search?q=<query>
 *
 * Fund/ETF/stock typeahead.
 *
 * Strategy (2026-07-10 — Yahoo-primary, free/keyless; see lib/funds/fmp.ts):
 *   1. Read cached hits from `fund_metrics` first.
 *   2. If the cache returned <5 hits, fall back to the live Yahoo /search
 *      endpoint (searchSymbols) and merge in any new hits. These live hits
 *      are NOT persisted as `fund_metrics` placeholder rows — that would spam
 *      the table with every symbol a user glances at without picking.
 *      Placeholders are only created later, when the user actually saves a
 *      holding (upsertHolding).
 *
 * Auth: any signed-in user. Rate-limit per-user 30/min — a courtesy cap on
 * repeated searches, not a provider-quota concern (Yahoo is free/keyless).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { searchCachedSymbols, type FundMetricsRow } from "@/lib/funds/intelligence";
import { searchSymbols } from "@/lib/funds/fmp";
import { rateLimit } from "@/lib/rate-limit";
import { unauthorized, badRequest, rateLimited } from "@/lib/api-error";

const QuerySchema = z.object({
  q: z.string().min(1).max(50),
});

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const rl = rateLimit(`funds-search:${user.id}`, 30, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  const parsed = QuerySchema.safeParse({ q: req.nextUrl.searchParams.get("q") ?? "" });
  if (!parsed.success) {
    return badRequest("invalid_request", parsed.error.issues);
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
