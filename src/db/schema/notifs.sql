-- compound-notifs D1 schema.
--
-- Per-user in-app notifications, split out from compound-core for
-- isolated growth + R2-archive lifecycle. Cutover from
-- compound-core.notifications happened in commit TBD (2026-05-26).
--
-- Bindings: DB_NOTIFS on both the main and consumer workers.
--
-- Schema is a verbatim copy of the compound-core.notifications definition
-- from src/db/schema/core.sql so the backfill could `INSERT INTO ...
-- SELECT * FROM ...` without column mapping. The only difference is the
-- foreign key reference is dropped — compound-notifs doesn't have
-- profiles, so we cannot reference it. App-level user_id validation
-- already lives in every insert path; the FK was defensive, not
-- load-bearing.

CREATE TABLE IF NOT EXISTS notifications (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  type         TEXT NOT NULL
                 -- Keep in lockstep with lib/types/db.ts NotificationType and
                 -- the latest CHECK-rebuild migration (0119).
                 CHECK (type IN (
                   'plaid_reauth_required','plaid_sync_failed','plaid_connected',
                   'unusual_activity','data_export_ready',
                   'account_deletion_scheduled','account_deletion_cancelled',
                   'coach_connected','coach_disconnected',
                   'subscription_payment_failed','subscription_trial_ending',
                   'subscription_superseded',
                   'spending_anomaly','monthly_report','recurring_detected',
                   'budget_threshold_warning','budget_threshold_over',
                   'coach_message','coach_invoice',
                   'goal_completed','goal_halfway','debt_paid_off',
                   'net_worth_milestone',
                   'system')),
  title        TEXT NOT NULL,
  body         TEXT,
  action_url   TEXT,
  metadata     TEXT,
  read_at      TEXT,
  dismissed_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications(user_id, created_at DESC) WHERE read_at IS NULL;
