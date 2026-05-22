-- Migration 0008: Active sessions registry
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0008_active_sessions.sql
--
-- One row per browser/device the user has signed in from. Populated by the
-- /auth/callback route after exchangeCodeForSession succeeds; refreshed by
-- middleware throttled to one write per session per 60s; revoked by the
-- user from /app/settings (delete the row + invalidate the Supabase session
-- via admin.auth.admin.signOut).
--
-- We don't try to be a perfect mirror of Supabase's auth.sessions table —
-- that lives in PG and rotates refresh tokens we never see directly. This
-- table is just enough for the settings UI to show "where am I signed in"
-- and let the user revoke unfamiliar entries.

CREATE TABLE IF NOT EXISTS active_sessions (
  id             TEXT PRIMARY KEY,                  -- our id (UUID)
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Supabase JWT `sid` (refresh token id) — lets us match a request's JWT
  -- to its row in this table without spelunking Supabase internals. Nullable
  -- only because legacy callbacks may not have populated it; new rows always
  -- carry it.
  supabase_sid   TEXT,
  ip             TEXT,                              -- best-effort, IP family agnostic
  user_agent     TEXT,                              -- truncated to ~250 chars
  -- Coarse device tag derived from UA at insert time (e.g. "Chrome on macOS").
  -- Persisted so the UI doesn't have to re-parse on every render.
  device_label   TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at     TEXT                                -- NULL = active
);

-- "Give me this user's live sessions, newest activity first" — the only
-- query the settings panel runs.
CREATE INDEX IF NOT EXISTS idx_active_sessions_user
  ON active_sessions(user_id, last_active_at DESC)
  WHERE revoked_at IS NULL;

-- Sweep stale rows (last_active_at older than 90 days) — nightly cron.
CREATE INDEX IF NOT EXISTS idx_active_sessions_stale
  ON active_sessions(last_active_at)
  WHERE revoked_at IS NULL;

-- Lookup by Supabase session id so the middleware refresh path can find
-- the matching row in O(log n) without scanning the user's session list.
CREATE INDEX IF NOT EXISTS idx_active_sessions_sid
  ON active_sessions(supabase_sid)
  WHERE supabase_sid IS NOT NULL;
