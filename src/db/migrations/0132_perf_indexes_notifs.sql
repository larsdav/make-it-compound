-- Apply to: compound-notifs
-- 0132: missing hot-path indexes for the notifications retention cleanup
-- (perf audit 2026-07-10).
--
-- cleanupNotifications (src/workers/cron/daily.ts) runs two unconditional
-- DELETEs across every user's notifications every night:
--
--   DELETE FROM notifications WHERE dismissed_at IS NOT NULL AND dismissed_at < ?
--   DELETE FROM notifications WHERE dismissed_at IS NULL     AND created_at < ?
--
-- The only existing indexes (idx_notifications_user_created, idx_notifications_unread)
-- both lead with user_id — neither DELETE filters by user_id (they sweep
-- ALL users' rows at once), so both statements full-scan every surviving
-- notification in the table each night, and the cost is paid twice (once per
-- DELETE) regardless of how few rows actually qualify.
--
-- Two partial indexes, one per DELETE's exact predicate:
--
-- Additive + idempotent (CREATE INDEX IF NOT EXISTS).

CREATE INDEX IF NOT EXISTS idx_notifications_dismissed
  ON notifications(dismissed_at)
  WHERE dismissed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_undismissed_created
  ON notifications(created_at)
  WHERE dismissed_at IS NULL;
