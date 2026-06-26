-- Migration 0110 — daily "safe to spend" summary opt-out.
-- Apply to: compound-core
--
-- The daily dispatcher (cron dayOfWeek=* → runDailySafeToSpendCron) writes one
-- in-app + push notification per active user per day with the live month's
-- Safe-to-Spend figure (lib/budget/safe-to-spend.ts) — the daily-return
-- engagement hook. Default ON (opt-out model, like every other channel in
-- notification_preferences); the fanout handler checks this column directly
-- before writing, then quiet-hours-gates the push (same pattern as the weekly
-- digest + bill reminders). A user with no month activity yet gets nothing.
--
-- Behavioral contract: specs/notifications-and-realtime.md §Daily summary.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0110_daily_summary_pref.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0110_daily_summary_pref.sql

ALTER TABLE notification_preferences
  ADD COLUMN daily_summary_enabled INTEGER NOT NULL DEFAULT 1;
