-- Migration 0054 — extend notification_preferences into the single source of
-- truth for every notification channel.
-- Apply to: compound-notifs
--
-- Background: the app had TWO disconnected preference stores —
--   • profiles.notification_prefs (JSON) — edited by the settings page, but
--     read by almost nothing (the inapp_plaid / inapp_activity toggles were
--     cosmetic; newsletter / product_updates live in ConvertKit).
--   • notification_preferences (this table) — honored by the nudge / wins /
--     monthly-report crons, but only editable via email unsubscribe links.
--
-- This migration folds every channel into notification_preferences so the
-- settings UI, the unsubscribe routes, and every send path read one row.
-- All new columns default to 1 (opt-out model) so existing users keep their
-- current behaviour — they're subscribed unless they explicitly opt out.
--
-- Channel → column map:
--   inapp_plaid_enabled         bell: reauth / sync-fail / bank-connected
--   inapp_anomaly_enabled       bell: spending anomaly
--   email_anomaly_enabled       spending-anomaly summary email
--   email_reauth_enabled        bank-reauth-required email
--   email_bill_reminders_enabled bill-due reminders (in-app today)
--   newsletter_enabled          mirrors ConvertKit consumer newsletter tag
--   product_updates_enabled     mirrors ConvertKit product-update tag
--
-- Apply to: compound-core (prod + dev)
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0054_notification_prefs_channels.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0054_notification_prefs_channels.sql

ALTER TABLE notification_preferences ADD COLUMN inapp_plaid_enabled          INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN inapp_anomaly_enabled        INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN email_anomaly_enabled        INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN email_reauth_enabled         INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN email_bill_reminders_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN newsletter_enabled           INTEGER NOT NULL DEFAULT 1;
ALTER TABLE notification_preferences ADD COLUMN product_updates_enabled      INTEGER NOT NULL DEFAULT 1;
