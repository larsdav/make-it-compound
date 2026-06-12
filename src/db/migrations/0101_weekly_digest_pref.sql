-- Migration 0101 — weekly money-story digest opt-out.
-- Apply to: compound-core
--
-- The Sunday digest (cron dispatcher dayOfWeek=0 → runWeeklyDigestCron)
-- writes one in-app + push notification per user per week summarizing the
-- week's money story (spend vs prior week, top category, budget-health
-- delta, the week's win). Default ON (opt-out model, like every other
-- channel in notification_preferences); the fanout handler checks this
-- column directly before writing (same pattern as bill reminders).
--
-- Behavioral contract: specs/notifications-and-realtime.md §Weekly digest.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0101_weekly_digest_pref.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0101_weekly_digest_pref.sql

ALTER TABLE notification_preferences
  ADD COLUMN weekly_digest_enabled INTEGER NOT NULL DEFAULT 1;
