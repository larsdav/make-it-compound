-- 0050_failed_webhooks_to_audit.sql
-- Apply to: compound-audit
--
-- Move `failed_webhooks` from compound-core to compound-audit. Per CLAUDE.md
-- every webhook concern (webhook_events, email_events) lives in compound-audit.
-- failed_webhooks was the lone holdout, eating core's 10 GB budget and
-- breaking the documented split.
--
-- Apply order:
--   1. Run THIS migration against compound-audit (creates the table there)
--   2. Backfill historical rows manually if any exist (see ops note below)
--   3. Run 0050b_drop_failed_webhooks_from_core.sql against compound-core
--
-- Backfill (only needed if there are existing rows — low-volume table):
--   wrangler d1 execute compound-core --remote --command \
--     "SELECT * FROM failed_webhooks" > /tmp/fw.json
--   then INSERT into compound-audit. Production typically has <10 rows; if
--   the table is empty in prod the drop step is safe to run immediately
--   after this migration.

CREATE TABLE IF NOT EXISTS failed_webhooks (
  id                TEXT PRIMARY KEY,
  webhook_event_id  TEXT,
  source            TEXT NOT NULL,
  payload_hash      TEXT,
  raw_payload       TEXT NOT NULL,
  attempts          INTEGER NOT NULL DEFAULT 0,
  last_error        TEXT,
  failed_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  admin_notified    INTEGER NOT NULL DEFAULT 0,
  admin_notified_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_failed_webhooks_notified
  ON failed_webhooks(admin_notified, failed_at) WHERE admin_notified = 0;
