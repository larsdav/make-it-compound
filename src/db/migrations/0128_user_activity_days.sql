-- Apply to: compound-core
-- 0128: per-day user-activity ledger (engagement P0).
--
-- The DAU/WAU/retention gap: profiles.last_active_at and
-- active_sessions.last_active_at are mutated-in-place "last seen" pointers,
-- audit_log auth.login undercounts (persistent Supabase sessions), and the
-- app_opened analytics events live in write-only Analytics Engine. None of
-- them can answer "which distinct days was this user active" — which blocks
-- both retention measurement and any future check-in streak mechanic.
--
-- One row per (user, UTC day), INSERT OR IGNORE'd from the exact same
-- throttled write path that already stamps last_active_at
-- (lib/sessions.ts refreshSessionActivity — web middleware + /api/mobile/boot),
-- so the write rate is already capped at 1/min/user and the first write of
-- each day inserts the row. `platform` records which client saw the user
-- FIRST that day (web|mobile) — later same-day activity on the other
-- platform is ignored by design (day-level granularity, not session-level).
--
-- Rows are purged after 730 days by the daily cron (same 2-year window as
-- budget_health_scores / weekly_wins) and deleted with the account.

CREATE TABLE IF NOT EXISTS user_activity_days (
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day           TEXT NOT NULL,              -- UTC calendar day, YYYY-MM-DD
  platform      TEXT,                       -- 'web' | 'mobile' | NULL (first client seen that day)
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, day)
);

-- Date-first index for DAU-by-day counts and retention-cohort scans
-- (the PK already covers per-user lookups).
CREATE INDEX IF NOT EXISTS idx_user_activity_days_day
  ON user_activity_days(day);
