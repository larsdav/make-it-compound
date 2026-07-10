/**
 * Active-sessions registry.
 *
 * Our mirror of "where is this user signed in." Populated at the magic-link
 * callback, refreshed cheaply by middleware (throttled to 1 write per
 * session per 60s), revoked from /app/settings or on `signOut`.
 *
 * The Supabase `sid` (refresh-token id) from the JWT is the join key —
 * matching a request's JWT to one row in this table without needing the
 * PG admin connection.
 */

import type { D1Database } from "@cloudflare/workers-types";

const REFRESH_THROTTLE_MS = 60_000;

export interface ActiveSessionRow {
  id:             string;
  user_id:        string;
  supabase_sid:   string | null;
  ip:             string | null;
  user_agent:     string | null;
  device_label:   string | null;
  created_at:     string;
  last_active_at: string;
  revoked_at:     string | null;
}

// Order matters — Edge/Opera/Brave all advertise Chrome too, so the
// derivative-browser matchers must run before Chrome's catch-all.
const OS_MATCHERS: Array<[RegExp, string]> = [
  [/Windows NT 10/i,      "Windows"],
  [/Mac OS X|Macintosh/i, "macOS"],
  [/iPhone|iPad|iPod/i,   "iOS"],
  [/Android/i,            "Android"],
  [/Linux/i,              "Linux"],
];
const BROWSER_MATCHERS: Array<[RegExp, string]> = [
  [/Edg\//i,        "Edge"],
  [/OPR\/|Opera/i,  "Opera"],
  [/Firefox\//i,    "Firefox"],
  [/Chrome\//i,     "Chrome"],
  [/Safari\//i,     "Safari"],
];

/**
 * Parse a User-Agent header into a short "Browser on OS" label. Best-effort
 * — falls back to "Unknown device" so the UI always has something to show.
 * We don't bring in a UA-parsing library to keep the bundle slim — the
 * heuristics below cover the four browsers and four OSes that account for
 * ~99% of real traffic on a consumer SaaS.
 */
export function deriveDeviceLabel(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const os      = OS_MATCHERS     .find(([re]) => re.test(ua))?.[1] ?? "Unknown OS";
  const browser = BROWSER_MATCHERS.find(([re]) => re.test(ua))?.[1] ?? "Unknown browser";
  return `${browser} on ${os}`;
}

/**
 * Insert a row when a user signs in. Idempotent on the supabase_sid — if
 * we already have a row for this Supabase session, update the last_active
 * stamp + UA/IP rather than duplicating.
 */
export async function recordSignIn(
  db:    D1Database,
  args: {
    userId:        string;
    supabaseSid?:  string | null;
    ip?:           string | null;
    userAgent?:    string | null;
    /** Explicit label override — native clients pass their own (the UA-based
     *  heuristic can't name a React-Native app). Web callers omit it and get
     *  the derived "Browser on OS" label. */
    deviceLabel?:  string | null;
  },
): Promise<{ id: string }> {
  const ua = args.userAgent?.slice(0, 250) ?? null;
  const deviceLabel = args.deviceLabel || deriveDeviceLabel(ua);

  // Path A: we have a sid — upsert by it.
  if (args.supabaseSid) {
    const existing = await db
      .prepare(
        "SELECT id FROM active_sessions " +
        "WHERE supabase_sid = ? AND user_id = ? AND revoked_at IS NULL LIMIT 1",
      )
      .bind(args.supabaseSid, args.userId)
      .first<{ id: string }>();
    if (existing) {
      await db
        .prepare(
          "UPDATE active_sessions " +
          "SET last_active_at = ?, ip = ?, user_agent = ?, device_label = ? " +
          "WHERE id = ?",
        )
        .bind(new Date().toISOString(), args.ip ?? null, ua, deviceLabel, existing.id)
        .run();
      return { id: existing.id };
    }
  }

  // Path B: brand-new row.
  const id = crypto.randomUUID();
  await db
    .prepare(
      "INSERT INTO active_sessions " +
      "(id, user_id, supabase_sid, ip, user_agent, device_label) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id, args.userId, args.supabaseSid ?? null, args.ip ?? null, ua, deviceLabel)
    .run();
  return { id };
}

/**
 * Refresh the last_active_at stamp on the row matching this user + sid.
 * Throttled to one write per minute via the in-memory `recentRefreshes`
 * map keyed by (userId+sid). Safe to call from middleware on every
 * authenticated request — the throttle keeps the write rate sane.
 */
const recentRefreshes = new Map<string, number>();

export async function refreshSessionActivity(
  db: D1Database,
  args: {
    userId: string;
    supabaseSid: string | null;
    ip?: string | null;
    /** Which client this request came from — recorded on the first activity
     *  of each UTC day in user_activity_days (web middleware passes "web",
     *  /api/mobile/boot passes "mobile"). */
    platform?: "web" | "mobile";
  },
): Promise<void> {
  // Throttle per (user, sid) — or per user when there is no sid. The native
  // Bearer path (mobile) reaches this from /api/mobile/boot, which is excluded
  // from the web middleware matcher, so it's the only place a mobile-only
  // user's profiles.last_active_at advances. profiles.last_active_at is stamped
  // regardless of sid; the active_sessions row update needs the sid to match a
  // row (a no-op for native sessions, which aren't mirrored there).
  const key = args.supabaseSid ? `${args.userId}|${args.supabaseSid}` : args.userId;
  const last = recentRefreshes.get(key) ?? 0;
  const now  = Date.now();
  if (now - last < REFRESH_THROTTLE_MS) return;
  recentRefreshes.set(key, now);

  const ts = new Date().toISOString();
  const statements = [
    db.prepare(
      "UPDATE profiles SET last_active_at = ? WHERE id = ?",
    ).bind(ts, args.userId),
    // Day-level activity ledger (migration 0128) — powers DAU/WAU/retention
    // and check-in streaks. Only the first write of each UTC day inserts;
    // the 60s throttle above keeps the attempt rate sane.
    db.prepare(
      "INSERT INTO user_activity_days (user_id, day, platform) VALUES (?, ?, ?) " +
      "ON CONFLICT (user_id, day) DO NOTHING",
    ).bind(args.userId, ts.slice(0, 10), args.platform ?? null),
  ];
  if (args.supabaseSid) {
    statements.unshift(
      db.prepare(
        "UPDATE active_sessions " +
        "SET last_active_at = ?, ip = COALESCE(?, ip) " +
        "WHERE user_id = ? AND supabase_sid = ? AND revoked_at IS NULL",
      ).bind(ts, args.ip ?? null, args.userId, args.supabaseSid),
    );
  }
  try {
    await db.batch(statements);
  } catch {
    // Best-effort — never let a session-activity write break a request.
    recentRefreshes.delete(key);
  }
}

/** List the user's active (non-revoked) sessions, newest activity first. */
export async function listActiveSessionsForUser(
  db:      D1Database,
  userId:  string,
): Promise<ActiveSessionRow[]> {
  const { results = [] } = await db
    .prepare(
      "SELECT id, user_id, supabase_sid, ip, user_agent, device_label, " +
      "       created_at, last_active_at, revoked_at " +
      "FROM active_sessions " +
      "WHERE user_id = ? AND revoked_at IS NULL " +
      "ORDER BY last_active_at DESC " +
      "LIMIT 50",
    )
    .bind(userId)
    .all<ActiveSessionRow>();
  return results;
}

/**
 * Mark a single session revoked. Returns the row's supabase_sid so the
 * caller can pair this with a Supabase admin signOut to invalidate the
 * actual refresh token (otherwise the cookie keeps working until expiry).
 */
export async function revokeSessionById(
  db: D1Database,
  args: { sessionId: string; userId: string },
): Promise<{ supabase_sid: string | null } | null> {
  const row = await db
    .prepare(
      "SELECT supabase_sid FROM active_sessions " +
      "WHERE id = ? AND user_id = ? AND revoked_at IS NULL LIMIT 1",
    )
    .bind(args.sessionId, args.userId)
    .first<{ supabase_sid: string | null }>();
  if (!row) return null;

  await db
    .prepare(
      "UPDATE active_sessions SET revoked_at = datetime('now') " +
      "WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .bind(args.sessionId, args.userId)
    .run();
  return row;
}

/**
 * Revoke every session for the user EXCEPT the one matching `exceptSid`
 * (typically the caller's own current session). Returns the list of
 * supabase_sid values that were revoked so the caller can fan out
 * Supabase admin signOut calls.
 */
export async function revokeAllSessionsForUser(
  db:           D1Database,
  args: { userId: string; exceptSid?: string | null },
): Promise<string[]> {
  let sql =
    "SELECT supabase_sid FROM active_sessions " +
    "WHERE user_id = ? AND revoked_at IS NULL";
  const binds: unknown[] = [args.userId];
  if (args.exceptSid) {
    sql += " AND (supabase_sid IS NULL OR supabase_sid <> ?)";
    binds.push(args.exceptSid);
  }
  const { results = [] } = await db.prepare(sql).bind(...binds).all<{ supabase_sid: string | null }>();

  let updateSql =
    "UPDATE active_sessions SET revoked_at = datetime('now') " +
    "WHERE user_id = ? AND revoked_at IS NULL";
  const updateBinds: unknown[] = [args.userId];
  if (args.exceptSid) {
    updateSql += " AND (supabase_sid IS NULL OR supabase_sid <> ?)";
    updateBinds.push(args.exceptSid);
  }
  await db.prepare(updateSql).bind(...updateBinds).run();

  return results
    .map((r) => r.supabase_sid)
    .filter((s): s is string => s !== null && s.length > 0);
}
