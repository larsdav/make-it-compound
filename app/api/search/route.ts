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
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { searchContent, type ContentTier } from "@/lib/ai/embeddings";
import { rateLimit } from "@/lib/rate-limit";

export async function GET(req: NextRequest) {
  // Per-IP rate limit — content search is public (no auth required) so the
  // IP is our only handle on a scraper. 60/min/IP covers any real user.
  const ip =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const rl = rateLimit(`content-search:${ip}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
    });
  }

  const query = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (!query) return NextResponse.json({ results: [] });
  if (query.length > 200) return NextResponse.json({ error: "Query too long" }, { status: 400 });

  const env = await getEnvAsync();
  const tier = await resolveTier(env);

  const results = await searchContent(query, tier, env, 20);
  return NextResponse.json({ results, tier });
}

async function resolveTier(env: Awaited<ReturnType<typeof getEnvAsync>>): Promise<ContentTier> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return "free";

  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();

  if (profile?.role === "admin" && user.email === process.env.ADMIN_EMAIL) {
    return "admin";
  }
  if (profile?.role === "coach") {
    const coachSub = await env.DB_CORE
      .prepare("SELECT status FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
      .bind(user.id)
      .first<{ status: string }>();
    if (coachSub?.status === "active" || coachSub?.status === "trialing") return "coach";
  }
  const sub = await env.DB_CORE
    .prepare("SELECT status FROM subscriptions WHERE user_id = ? LIMIT 1")
    .bind(user.id)
    .first<{ status: string }>();
  if (sub?.status === "active" || sub?.status === "trialing") return "subscriber";

  return "free";
}
