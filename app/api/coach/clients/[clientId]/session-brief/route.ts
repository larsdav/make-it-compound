/**
 * GET /api/coach/clients/[clientId]/session-brief?refresh=1
 *
 * Generates (or returns the KV-cached) pre-session brief for the requested
 * client. Auth gate: caller must have an active coach_connections row for
 * this client, OR be an admin. 4-hour KV cache keyed by
 * `session_brief:{coachId}:{clientId}:{YYYY-MM-DD}` — the date is part of
 * the key so stale briefs never persist into the next day.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, rateLimited } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { buildSessionBrief, type Brief } from "@/lib/coach/session-brief";

const CACHE_TTL_SECONDS = 4 * 60 * 60;

interface BriefPayload {
  generatedAt: string;
  fromCache:   boolean;
  brief:       Brief;
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;

  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  // Coach-surface client intelligence — block the admin bypass, matching the
  // snapshot-pdf / compliance-export boundary. An admin views client data via
  // the /admin surface, never via another coach's AI session brief.
  if (!access.ok || access.isAdminBypass) return notFound();

  // Per-(coach, client) limit. The 4h KV cache means cold-loads dominate,
  // but `?refresh=1` bypasses it and runs a fresh Workers AI call. Cap
  // refresh spam at 10/min per coach-client pair.
  const rl = rateLimit(`session-brief:${user.id}:${clientId}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const env = await getEnvAsync();
  const date = new Date().toISOString().slice(0, 10);
  const cacheKey = `session_brief:${user.id}:${clientId}:${date}`;
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";

  if (!refresh) {
    const cached = await env.KV_CACHE.get(cacheKey);
    if (cached) {
      void logCoachAccess({ coachId: user.id, customerId: clientId, action: "client.view", isAdmin: access.isAdminBypass }).catch(() => undefined);
      return NextResponse.json({ ...(JSON.parse(cached) as BriefPayload), fromCache: true });
    }
  }

  const brief = await buildSessionBrief(clientId, env);
  const payload: BriefPayload = {
    generatedAt: new Date().toISOString(),
    fromCache:   false,
    brief,
  };
  await env.KV_CACHE.put(cacheKey, JSON.stringify(payload), { expirationTtl: CACHE_TTL_SECONDS });

  void logCoachAccess({ coachId: user.id, customerId: clientId, action: "client.view", isAdmin: access.isAdminBypass }).catch(() => undefined);

  return NextResponse.json(payload);
}
