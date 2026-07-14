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
import { getEnvAsync } from "@/lib/cf-context";
import { searchContent } from "@/lib/ai/embeddings";
import { resolveContentTier } from "@/lib/search/content-tier";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { writeMetric } from "@/lib/analytics/metric";
import { badRequest, rateLimited } from "@/lib/api-error";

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

  // 8, not 20: on the small dedicated content index, broad queries score
  // nearly the whole corpus above the relevance floor — a topK cap keeps the
  // dropdown to the best-ranked handful instead of an 18-item wall.
  const results = await searchContent(query, tier, env, 8);

  // Content-strategy mining (2026-07-14): every search is a data point, and
  // value2=0 rows are the gold — what visitors looked for and didn't find is
  // the blog topic pipeline. Anonymous marketing surface: the query string
  // (truncated) is the only payload, never a user id.
  writeMetric(env, "marketing.content_search", {
    value: 1,
    value2: results.length,
    label1: query.slice(0, 64),
  });

  return NextResponse.json({ results, tier });
}
