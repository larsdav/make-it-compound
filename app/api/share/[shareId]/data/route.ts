/**
 * GET /api/share/{shareId}/data — PUBLIC, token-based.
 *
 * No auth. The shareId IS the bearer credential. Anyone holding the link
 * gets a read-only aggregate of the owner's current-month budget. Never
 * exposes individual transactions, merchants, or descriptions.
 *
 * Rate-limited: 30 req/min/IP via the KV-backed limiter so the limit holds
 * across edge isolates (the in-process limiter resets per cold isolate and is
 * independent per colo — too leaky for an unauthenticated public endpoint).
 * A stolen link can be enumerated by category, but not by transaction.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, notFound, rateLimited } from "@/lib/api-error";
import { rateLimitKv } from "@/lib/rate-limit";
import { loadActiveLink, buildSharedSummary } from "@/lib/household-share";

export async function GET(
  req:  NextRequest,
  ctx:  { params: Promise<{ shareId: string }> },
) {
  const ip =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";

  const env = await getEnvAsync();
  const rl = await rateLimitKv(env.KV_CACHE, `share-view:${ip}`, 30, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const { shareId } = await ctx.params;

  const link = await loadActiveLink(shareId, env);
  if (!link) return notFound("Share link not found or expired");

  const summary = await buildSharedSummary(link, env);
  if (!summary) return apiError(500, "Could not build summary");

  // Fire-and-forget — don't block the response on the timestamp write.
  void env.DB_CORE
    .prepare("UPDATE household_share_links SET last_viewed_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), shareId)
    .run()
    .catch(() => undefined);

  return NextResponse.json(summary);
}
