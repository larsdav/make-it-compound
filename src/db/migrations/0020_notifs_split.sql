-- Migration 0020 — drop notifications from compound-core.
-- Apply to: compound-core
--
-- Notifications moved to compound-notifs in commit TBD (2026-05-26).
-- Data was backfilled via wrangler d1 export + execute. App code now
-- reads/writes DB_NOTIFS exclusively. This migration removes the
-- now-unused table from compound-core to free up its growth runway.
--
-- Apply ON compound-core only (NOT on compound-notifs which has the
-- live table).
--
-- Apply order:
--   1. Deploy code that points at DB_NOTIFS (already shipped)
--   2. Smoke-test in prod (read a notification, write a new one)
--   3. Apply this migration
--
-- If you need to roll back, re-apply src/db/schema/core.sql's
-- `notifications` CREATE TABLE block — but the data on compound-notifs
-- is now canonical and won't auto-flow back. Better to fix-forward.

DROP INDEX IF EXISTS idx_notifications_unread;
DROP INDEX IF EXISTS idx_notifications_user_created;
DROP TABLE IF EXISTS notifications;
