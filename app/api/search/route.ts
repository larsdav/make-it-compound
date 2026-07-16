/**
 * GET /api/search?q=<query>
 *
 * Semantic search over published Sanity content (blog posts, resources,
 * courses). Tier-aware: premium content above the caller's tier is
 * returned with `locked: true` so the client can render an upgrade nudge
 * instead of the body.
 *
 * Tier derivation:
 *   • admin       — profile.role='admin' AND email matches ADMIN_EMAIL
 *   • coach       — profile.role='coach' AND has an active coach_subscriptions row
 *   • subscriber  — has an active/trialing consumer subscriptions row
 *   • free        — everyone else (including signed-out callers)
 */

import { NextResponse, type NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { getEnvAsync } from "@/lib/cf-context";
import { searchContent, type ContentSearchResult } from "@/lib/ai/embeddings";
import { resolveContentTier } from "@/lib/search/content-tier";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { writeMetric } from "@/lib/analytics/metric";
import { badRequest, rateLimited } from "@/lib/api-error";

/** 1h — content only changes via the Sanity webhook (on-demand re-index),
 *  and a stale search result here is low-stakes (never a security/consistency
 *  issue). Don't extend: keep this short relative to how rarely it costs
 *  anything to miss. */
const CACHE_TTL_SECONDS = 60 * 60;

/** Normalizes for the cache key ONLY — never mutates the query string sent
 *  to searchContent. Collapses the kind of near-duplicate requests
 *  search-as-you-type produces (extra trailing space, a shift-held capital)
 *  onto the same cache entry. */
function normalizeForCacheKey(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function GET(req: NextRequest) {
  // Per-IP rate limit — content search is public (no auth required) so the
  // IP is our only handle on a scraper. 60/min/IP covers any real user.
  // Each request runs an embedding + Vectorize query, so this is a (small)
  // spend path — use the KV-backed limiter so it holds across edge isolates.
  const ip =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const env = await getEnvAsync();
  const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;
  const rl = kvBinding
    ? await rateLimitKv(kvBinding, `content-search:${ip}`, 60, 60_000)
    : rateLimit(`content-search:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter);
  }

  const query = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (!query) return NextResponse.json({ results: [] });
  if (query.length > 200) return badRequest("Query too long");

  const tier = await resolveContentTier(env);

  // KV response cache (2026-07-16): search-as-you-type debounces 350ms
  // client-side, but every keystroke that clears the debounce still runs a
  // query embedding + (3+ results) a reranker call — two model calls per
  // request on a PUBLIC unauthenticated surface. Tier is part of the key
  // (results are tier-gated — the `locked` flag differs per caller), so tier
  // must resolve before the cache is checked, not before.
  const cacheKey = `content_search:${tier}:${createHash("sha256").update(normalizeForCacheKey(query)).digest("hex")}`;
  if (kvBinding) {
    const cached = await kvBinding.get<ContentSearchResult[]>(cacheKey, "json").catch(() => null);
    if (cached) {
      // Cache hits still count for search-strategy mining (see the miss-path
      // note below) — writeMetric fires on EVERY request, cached or not, so
      // search analytics never loses a data point to the cache.
      writeMetric(env, "marketing.content_search", {
        value: 1,
        value2: cached.length,
        label1: query.slice(0, 64),
      });
      return NextResponse.json({ results: cached, tier });
    }
  }

  // 8, not 20: on the small dedicated content index, broad queries score
  // nearly the whole corpus above the relevance floor — a topK cap keeps the
  // dropdown to the best-ranked handful instead of an 18-item wall.
  const results = await searchContent(query, tier, env, 8);

  // Content-strategy mining (2026-07-14): every search is a data point, and
  // value2=0 rows are the gold — what visitors looked for and didn't find is
  // the blog topic pipeline. Anonymous marketing surface: the query string
  // (truncated) is the only payload, never a user id. Fires on cache misses
  // here AND on cache hits above — never skip it for a cached response.
  writeMetric(env, "marketing.content_search", {
    value: 1,
    value2: results.length,
    label1: query.slice(0, 64),
  });

  // Cache only a successful result set — never cache empty results from a
  // budget-exhausted/error path (those should keep retrying, not get pinned
  // to "no results" for an hour).
  if (kvBinding && results.length > 0) {
    await kvBinding
      .put(cacheKey, JSON.stringify(results), { expirationTtl: CACHE_TTL_SECONDS })
      .catch(() => undefined);
  }

  return NextResponse.json({ results, tier });
}
