-- Migration 0056 — add inapp_monthly_report_enabled to notification_preferences.
-- Apply to: compound-notifs
--
-- The monthly-report bell notification (type='monthly_report', added 0055)
-- needs its own opt-out column so a user can mute the in-app reminder
-- independently of the monthly-report EMAIL (email_monthly_report_enabled).
-- Opt-out model: default 1 (subscribed) so existing users keep the alert.
--
-- Apply to: compound-core (prod + dev)
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0056_notif_prefs_inapp_monthly_report.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0056_notif_prefs_inapp_monthly_report.sql

ALTER TABLE notification_preferences ADD COLUMN inapp_monthly_report_enabled INTEGER NOT NULL DEFAULT 1;
