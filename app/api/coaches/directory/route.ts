/**
 * GET /api/coaches/directory?specialty=...&cursor=...&limit=...
 *
 * In-app coach directory — only callable by authenticated users with an
 * active or trialing subscription. Returns approved coaches who are
 * currently accepting clients. Cursor-paginated; no offset math.
 *
 * Privacy: we return display name → first name + last initial only.
 * The coach's email, full last name, and billing IDs never leave the API.
 */

import { type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isEntitledToApp } from "@/lib/billing/entitlement";
import { unauthorized, badRequest, forbidden } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { coachDirectoryCacheKey } from "@/lib/coach/directory-cache";
import { r2Url } from "@/lib/r2-public-url";

const QuerySchema = z.object({
  specialty: z.string().trim().min(1).max(50).optional(),
  cursor:    z.string().optional(),
  limit:     z.coerce.number().int().min(1).max(20).default(10),
});

interface CoachRow {
  id:                   string;
  display_name:         string;
  short_bio:            string | null;
  bio:                  string | null;
  specialties:          string;   // JSON array
  booking_url:          string | null;
  avatar_r2_key:        string | null;
  profile_avatar_r2_key: string | null;
  created_at:           string;
}

function splitName(displayName: string): { firstName: string; lastInitial: string } {
  const parts = displayName.trim().split(/\s+/);
  return {
    firstName:   parts[0] ?? displayName,
    lastInitial: parts.length > 1 ? (parts[parts.length - 1]?.[0]?.toUpperCase() ?? "") : "",
  };
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = QuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);
  const { specialty, cursor, limit } = parsed.data;

  const env = await getEnvAsync();

  // Entitlement gate — same decider as the /app/* middleware gate
  // (own sub OR coach bundle OR household coverage OR sponsored seat, plus
  // the founder-admin override). The old inline own-`subscriptions` check
  // 403'd entitled users with no personal sub row: the founder (personal sub
  // superseded by the coach plan), household partners, and sponsored clients
  // — while the web page (server component behind middleware) let them
  // through. Mobile hits this route directly, so it must mirror the gate.
  const entitled = await isEntitledToApp(env, user.id);
  if (!entitled) {
    return forbidden("Active subscription required");
  }

  // The directory result is NON-personalized (display name → first name + last
  // initial, public bio, public avatar — no per-user fields), so a given
  // (specialty, cursor, limit) page is byte-identical for every subscribed
  // user. Cache the computed page in KV (10min) shared across all callers so
  // one D1 scan serves everyone instead of one scan per request. The
  // subscription gate above stays BEFORE the cache read so gating is never
  // skipped. Busted on coach approval / accepting-clients toggle.
  const dirCacheKey = coachDirectoryCacheKey(specialty, cursor, limit);
  const cachedDir = await env.KV_CACHE.get(dirCacheKey).catch(() => null);
  if (cachedDir) {
    try {
      return jsonPrivate(JSON.parse(cachedDir), { maxAge: 600, staleWhileRevalidate: 3600 });
    } catch { /* fall through to recompute */ }
  }

  // Cursor is `${created_at}|${id}` to keep ordering stable across pages.
  const [cursorTime, cursorId] = cursor ? cursor.split("|") : [undefined, undefined];

  const filters: string[] = [
    "cp.application_status = 'approved'",
    "cp.is_accepting_clients = 1",
  ];
  const binds: Array<string | number> = [];

  if (specialty) {
    // SQLite JSON1 not guaranteed on D1 — use LIKE on the JSON array string.
    filters.push("cp.specialties LIKE ?");
    binds.push(`%"${specialty}"%`);
  }
  if (cursorTime && cursorId) {
    filters.push("(cp.created_at, cp.id) < (?, ?)");
    binds.push(cursorTime, cursorId);
  }

  const sql = `
    SELECT cp.id, cp.display_name, cp.short_bio, cp.bio, cp.specialties,
           cp.booking_url, cp.avatar_r2_key,
           p.avatar_r2_key AS profile_avatar_r2_key, cp.created_at
    FROM coach_profiles cp
    LEFT JOIN profiles p ON p.id = cp.id
    WHERE ${filters.join(" AND ")}
    ORDER BY cp.created_at DESC, cp.id DESC
    LIMIT ?`;

  const { results } = await env.DB_CORE.prepare(sql).bind(...binds, limit + 1).all<CoachRow>();
  const rows = results ?? [];
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore && page.length > 0
    ? `${page[page.length - 1]!.created_at}|${page[page.length - 1]!.id}`
    : null;

  const coaches = page.map((c) => {
    const { firstName, lastInitial } = splitName(c.display_name);
    let specialties: string[] = [];
    try { specialties = JSON.parse(c.specialties); } catch { /* keep [] */ }
    const bio = (c.short_bio ?? c.bio ?? "").slice(0, 120);
    return {
      id:           c.id,
      firstName,
      lastInitial,
      bio,
      specialties,
      bookingUrl:   c.booking_url ?? "",
      // Directory photo first; fall back to the coach's personal avatar.
      avatarUrl:    (() => {
        const key = c.avatar_r2_key ?? c.profile_avatar_r2_key;
        return key ? r2Url(key) : null;
      })(),
    };
  });

  const payload = { coaches, nextCursor };
  // Shared 10min KV cache (see dirCacheKey above) — one D1 scan serves every
  // browsing user. TTL slightly above the browser maxAge so a colo re-warm is
  // cheap. Fire-and-forget.
  await env.KV_CACHE.put(dirCacheKey, JSON.stringify(payload), { expirationTtl: 660 }).catch(() => undefined);

  // Coach directory rarely changes within a session. 10min fresh + 1hr
  // stale-while-revalidate lets the browser back-button feel instant.
  return jsonPrivate(payload, { maxAge: 600, staleWhileRevalidate: 3600 });
}
