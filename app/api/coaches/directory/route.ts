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
import { getCachedGateRows, setCachedGateRows, gateForApp, type GateCacheShape } from "@/lib/subscription";
import { sponsorshipCovers } from "@/schemas/domain/subscription";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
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

/**
 * The /app/*-equivalent gate decision (own sub OR coach bundle OR household
 * coverage OR sponsored seat), via the SAME 5-min KV gate cache
 * (sub-gate:<userId>) middleware.ts reads/warms — instead of the
 * deliberately-uncached `isEntitledToApp` (lib/billing/entitlement.ts), which
 * re-reads ground truth from D1 on every call by design (background jobs
 * like the entitlement reaper must see PAST a stale cache — see that file's
 * header comment). This route doesn't need ground truth, just the same
 * answer /app/* would give, so the cache — falling back to D1 + backfilling
 * it on a miss, mirroring middleware's own cache-miss shape — is the correct
 * (and far cheaper) source.
 *
 * NOTE (intentional semantic shift from the old isEntitledToApp call): this
 * aligns directory access with /app/* access exactly — a sponsored user in
 * their 14-day grace window, or the founder admin, now passes here the same
 * way they pass /app/*, rather than isEntitledToApp's stricter, no-grace
 * churn-teardown check.
 */
async function resolveDirectoryGateAllowed(
  env: Awaited<ReturnType<typeof getEnvAsync>>,
  user: { id: string; email: string },
): Promise<boolean> {
  let cached = await getCachedGateRows(env.KV_CACHE, user.id);
  if (!cached) {
    const [sub, coachSub, prof, seat] = await Promise.all([
      env.DB_CORE
        .prepare("SELECT status, trial_ends_at, current_period_ends_at, plan_tier FROM subscriptions WHERE user_id = ? LIMIT 1")
        .bind(user.id)
        .first<{ status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null; current_period_ends_at: string | null; plan_tier: "base" | "plus" }>()
        .catch(() => null),
      env.DB_CORE
        .prepare("SELECT status, trial_ends_at FROM coach_subscriptions WHERE coach_id = ? LIMIT 1")
        .bind(user.id)
        .first<{ status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null }>()
        .catch(() => null),
      env.DB_CORE
        .prepare("SELECT household_id FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ household_id: string | null }>()
        .catch(() => null),
      env.DB_CORE
        .prepare("SELECT status, ended_at FROM sponsored_seats WHERE client_user_id = ? ORDER BY started_at DESC LIMIT 1")
        .bind(user.id)
        .first<{ status: string; ended_at: string | null }>()
        .catch(() => null),
    ]);

    let householdOwnerSub: { status: "trialing" | "active" | "past_due" | "cancelled" | "paused"; trial_ends_at: string | null; plan_tier?: "base" | "plus" } | null = null;
    let isHouseholdMember = false;
    if (prof?.household_id) {
      const ownerRow = await env.DB_CORE
        .prepare(
          "SELECT s.status AS owner_status, s.trial_ends_at AS owner_trial, s.plan_tier AS owner_tier " +
          "FROM households h LEFT JOIN subscriptions s ON s.user_id = h.owner_id " +
          "WHERE h.id = ? AND h.owner_id != ? LIMIT 1",
        )
        .bind(prof.household_id, user.id)
        .first<{ owner_status: "trialing" | "active" | "past_due" | "cancelled" | "paused" | null; owner_trial: string | null; owner_tier: "base" | "plus" | null }>()
        .catch(() => null);
      if (ownerRow) {
        isHouseholdMember = true;
        householdOwnerSub = ownerRow.owner_status
          ? { status: ownerRow.owner_status, trial_ends_at: ownerRow.owner_trial, plan_tier: ownerRow.owner_tier ?? "base" }
          : null;
      }
    }

    cached = {
      sub,
      coachSub,
      householdOwnerSub,
      isHouseholdMember,
      sponsorCovered:    seat ? sponsorshipCovers(seat) : false,
      isSponsoredClient: !!seat,
    } satisfies GateCacheShape;
    // Backfill so the next call (this user, any /api/* route consulting the
    // same cache) hits KV instead of D1 for the rest of the 5-min TTL.
    // Fire-and-forget — never block the response on the cache write.
    void setCachedGateRows(env.KV_CACHE, user.id, cached);
  }

  const allowed = gateForApp(cached.sub, {
    coachSubscription:          cached.coachSub,
    householdOwnerSubscription: cached.householdOwnerSub ?? null,
    isHouseholdMember:          cached.isHouseholdMember ?? false,
    sponsorCovered:             cached.sponsorCovered ?? false,
    isSponsoredClient:          cached.isSponsoredClient ?? false,
  }).allow;
  if (allowed) return true;

  // Founder-admin bypass — mirrors middleware.ts's /app/* gate and
  // isEntitledToApp's equivalent override. Only paid when the gate would
  // otherwise deny (isPlatformAdmin is already cheap for a non-admin email —
  // it short-circuits before any D1 read — but there's no reason to pay even
  // that for the common allowed case).
  return isPlatformAdmin(user, env).catch(() => false);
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
  // Routed through the shared gate KV cache (resolveDirectoryGateAllowed)
  // rather than the deliberately-uncached isEntitledToApp — see that
  // function's doc comment.
  const entitled = await resolveDirectoryGateAllowed(env, user);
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
