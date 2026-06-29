-- Apply to: compound-core

-- Expand notification_log.notification_type CHECK to include proper distinct
-- types for winback, trial email, stale-items notice, and renewal-reminder.
-- The prior four types (mid_month_nudge, win_of_week, monthly_report,
-- reengagement) are preserved so existing rows remain valid.
--
-- Why: stale-items, winback, trial-emails, and renewal-reminder all crowd
-- into the 'reengagement' bucket and distinguish only via email_subject LIKE
-- prefix hacks.  Adding the proper types to the constraint removes the
-- workaround so new cron code can log clean rows without a workaround.
--
-- SQLite can't ALTER a CHECK constraint in place — table recreated in place.

CREATE TABLE notification_log_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL
    CHECK (notification_type IN (
      'mid_month_nudge',
      'win_of_week',
      'monthly_report',
      'reengagement',
      'winback',
      'trial_email',
      'stale_items_notice',
      'renewal_reminder'
    )),
  sent_at TEXT NOT NULL,
  email_subject TEXT,
  resend_message_id TEXT
);

INSERT INTO notification_log_new SELECT * FROM notification_log;

DROP INDEX IF EXISTS idx_notification_log_user_type;
DROP TABLE notification_log;
ALTER TABLE notification_log_new RENAME TO notification_log;

CREATE INDEX IF NOT EXISTS idx_notification_log_user_type
  ON notification_log(user_id, notification_type, sent_at DESC);
