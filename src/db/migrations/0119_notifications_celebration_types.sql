-- Migration 0119 — celebration types + missing coach/billing types in the
-- notifications CHECK (growth plan WS-4).
-- Apply to: compound-notifs
--
-- Adds the four milestone-celebration types the WS-4 seams and cron insert:
--   goal_completed / goal_halfway / debt_paid_off / net_worth_milestone
--
-- ALSO FIXES A LATENT BUG: the last CHECK rebuild was 0077, so the types
-- added to the TS union since then — 'coach_message', 'coach_invoice',
-- 'subscription_superseded' — were never added to the constraint. Their
-- inserts failed `CHECK constraint failed: notifications` inside notify()'s
-- catch, silently dropping the coach-message / coach-invoice /
-- superseded-subscription bell + push (the emails still sent). This rebuild
-- brings the constraint back in lockstep with lib/types/db.ts.
--
-- SQLite can't ALTER a CHECK — standard table-rebuild pattern, identical to
-- migrations 0052 / 0055 / 0064 / 0077.
--
-- NOT needed on: compound-core, compound-ledger, compound-audit,
-- compound-sessions, compound-cache.
--
-- Apply command:
--   npx wrangler d1 execute compound-notifs      --remote --file=src/db/migrations/0119_notifications_celebration_types.sql
--   npx wrangler d1 execute compound-notifs-dev  --remote --file=src/db/migrations/0119_notifications_celebration_types.sql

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

INSERT INTO notifications_new SELECT * FROM notifications;

DROP TABLE notifications;

ALTER TABLE notifications_new RENAME TO notifications;

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications(user_id, created_at DESC) WHERE read_at IS NULL;
