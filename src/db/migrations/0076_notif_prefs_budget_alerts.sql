-- Migration 0076 — add budget-threshold alert prefs to notification_preferences.
-- Apply to: compound-core
--
-- Proactive budget alerts (Spec 1): when a Plaid sync pushes a category over a
-- configurable share of its envelope, notify() drops a bell + push alert. Two
-- new columns on the single-source-of-truth prefs table (opt-out model, like
-- migrations 0054 / 0056):
--   • inapp_budget_alerts_enabled — master toggle for the budget-threshold bell.
--   • budget_alert_threshold_pct  — the WARNING tier %, 50–100. 100 means
--                                   "over-budget only" (no early warning). The
--                                   over-budget alert always fires when enabled.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0076_notif_prefs_budget_alerts.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0076_notif_prefs_budget_alerts.sql

ALTER TABLE notification_preferences
  ADD COLUMN inapp_budget_alerts_enabled INTEGER NOT NULL DEFAULT 1;

ALTER TABLE notification_preferences
  ADD COLUMN budget_alert_threshold_pct INTEGER NOT NULL DEFAULT 90
    CHECK (budget_alert_threshold_pct BETWEEN 50 AND 100);
