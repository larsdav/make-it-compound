-- compound-notifs D1 schema.
--
-- Per-user in-app notifications, split out from compound-core for
-- isolated growth + R2-archive lifecycle. Staged cutover from
-- compound-core.notifications — see docs/db-split-plan.md for the
-- dual-write + read-flip plan. Until cutover this table is EMPTY; the
-- app reads from compound-core.notifications.
--
-- Bindings: DB_NOTIFS on both the main and consumer workers.
--
-- Schema must match compound-core.notifications EXACTLY so the cutover
-- can `INSERT INTO compound-notifs.notifications SELECT * FROM core` —
-- any divergence here must be reflected as an ALTER on core's table.

CREATE TABLE IF NOT EXISTS notifications (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  household_id  TEXT,
  kind          TEXT NOT NULL,                     -- bill_due | unusual_spend | bank_reauth | etc
  title         TEXT NOT NULL,
  body          TEXT,
  cta_label     TEXT,
  cta_href      TEXT,
  metadata      TEXT,                              -- JSON
  read_at       TEXT,                              -- NULL = unread
  archived_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_household_created
  ON notifications(household_id, created_at DESC)
  WHERE household_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications(user_id, read_at)
  WHERE read_at IS NULL;
