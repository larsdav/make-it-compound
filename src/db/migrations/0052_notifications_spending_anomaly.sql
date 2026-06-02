-- Migration 0052 — add spending_anomaly to notifications CHECK constraint.
-- Apply to: compound-notifs
--
-- lib/anomaly-spending.ts calls notify() with type='spending_anomaly', but
-- the CHECK constraint in compound-notifs only listed the original 12 types.
-- Every anomaly notification call was failing with:
--   D1_ERROR: CHECK constraint failed: notifications
-- …caught by notify()'s outer try/catch and logged as notify_threw in Sentry.
--
-- SQLite does not support ALTER TABLE … MODIFY CONSTRAINT, so we use the
-- standard table-rebuild pattern (create new → copy → drop old → rename).
--
-- Apply to: compound-notifs (prod + dev)
-- NOT needed on: compound-core, compound-ledger, compound-audit, compound-sessions
--
-- Apply command:
--   npx wrangler d1 execute compound-notifs      --remote --file=src/db/migrations/0052_notifications_spending_anomaly.sql
--   npx wrangler d1 execute compound-notifs-dev  --remote --file=src/db/migrations/0052_notifications_spending_anomaly.sql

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
                   'spending_anomaly','system')),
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
