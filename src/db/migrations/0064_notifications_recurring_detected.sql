-- Migration 0064 — add recurring_detected to notifications CHECK constraint.
-- Apply to: compound-notifs
--
-- syncRecurringStreams (lib/plaid/recurring.ts) now drops a bell notification
-- when Plaid detects a NEW recurring charge (type='recurring_detected',
-- suppressed on an item's baseline sync). The CHECK constraint in
-- compound-notifs only listed 14 types, so the insert would fail with:
--   D1_ERROR: CHECK constraint failed: notifications
--
-- SQLite does not support ALTER TABLE … MODIFY CONSTRAINT, so we use the
-- standard table-rebuild pattern (create new → copy → drop old → rename),
-- identical to migrations 0052 + 0055.
--
-- Apply to: compound-notifs (prod + dev)
-- NOT needed on: compound-core, compound-ledger, compound-audit, compound-sessions
--
-- Apply command:
--   npx wrangler d1 execute compound-notifs      --remote --file=src/db/migrations/0064_notifications_recurring_detected.sql
--   npx wrangler d1 execute compound-notifs-dev  --remote --file=src/db/migrations/0064_notifications_recurring_detected.sql

CREATE TABLE notifications_new (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  type         TEXT NOT NULL
                 CHECK (type IN (
                   'plaid_reauth_required','plaid_sync_failed','plaid_connected',
                   'unusual_activity','data_export_ready',
                   'account_deletion_scheduled','account_deletion_cancelled',
                   'coach_connected','coach_disconnected',
                   'subscription_payment_failed','subscription_trial_ending',
                   'spending_anomaly','monthly_report','recurring_detected','system')),
  title        TEXT NOT NULL,
  body         TEXT,
  action_url   TEXT,
  metadata     TEXT,
  read_at      TEXT,
  dismissed_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO notifications_new SELECT * FROM notifications;

DROP TABLE notifications;

ALTER TABLE notifications_new RENAME TO notifications;

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications(user_id, created_at DESC) WHERE read_at IS NULL;
