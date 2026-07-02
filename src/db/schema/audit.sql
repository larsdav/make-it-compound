-- compound-audit D1 schema
-- Append-only audit and webhook records. Daily cron archives rows older than
-- 90 days to R2 (NDJSON) and deletes them.
--
-- Cross-DB FKs are NOT enforced. user_id references compound-core.profiles.

PRAGMA foreign_keys = ON;

-- ── audit_log ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_log (
  id             TEXT PRIMARY KEY,
  user_id        TEXT,
  action         TEXT NOT NULL,
  target_user_id TEXT,
  metadata       TEXT NOT NULL DEFAULT '{}',
  resource_type  TEXT,
  resource_id    TEXT,
  ip_address     TEXT,
  user_agent     TEXT,
  success        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- Tamper-evident hash chain — see migration 0006 for design notes.
  prev_hash      TEXT,
  row_hash       TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_log_user_created
  ON audit_log(user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_log_action_created
  ON audit_log(action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_created
  ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_row_hash
  ON audit_log(row_hash)
  WHERE row_hash IS NOT NULL;

-- ── webhook_events ──────────────────────────────────────────────────────────
-- Idempotency ledger for inbound webhooks. payload_hash = provider event id.
CREATE TABLE IF NOT EXISTS webhook_events (
  id               TEXT PRIMARY KEY,
  source           TEXT NOT NULL, -- 'plaid','paddle','resend','sanity'
  payload_hash     TEXT NOT NULL,
  webhook_type     TEXT,
  webhook_code     TEXT,
  item_id          TEXT,
  raw_payload      TEXT NOT NULL,
  signature_header TEXT,
  status           TEXT NOT NULL DEFAULT 'received'
                     CHECK (status IN ('received','processing','processed','failed','dead_letter')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_attempt_at  TEXT,
  last_error       TEXT,
  received_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  processed_at     TEXT,
  flagged_for_review_at TEXT,
  UNIQUE (source, payload_hash)
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_status
  ON webhook_events(status, received_at);
CREATE INDEX IF NOT EXISTS idx_webhook_events_item_id
  ON webhook_events(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_webhook_events_flagged
  ON webhook_events(flagged_for_review_at)
  WHERE flagged_for_review_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_webhook_events_received
  ON webhook_events(received_at DESC);

-- ── plaid_item_errors ───────────────────────────────────────────────────────
-- Error history per Plaid Item. Currently written by NOTHING — the retry
-- classifier this table was built to feed (lib/plaid/error-classifier.ts) was
-- deleted as dead code (zero call sites; the live path is classifyPlaidError
-- in lib/plaid.ts, which doesn't persist here). The table still participates
-- in the daily retention sweep (90 days, src/workers/cron/daily.ts) and is
-- kept in schema for a future classifier to write into — it is not otherwise
-- load-bearing today.
CREATE TABLE IF NOT EXISTS plaid_item_errors (
  id              TEXT PRIMARY KEY,
  item_id         TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  error_code      TEXT NOT NULL,
  error_message   TEXT,
  retry_decision  TEXT, -- 'retried','skipped','user_notified'
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_plaid_item_errors_item
  ON plaid_item_errors(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plaid_item_errors_user
  ON plaid_item_errors(user_id, created_at DESC);

-- ── email_events ────────────────────────────────────────────────────────────
-- Resend/Postmark webhook events — for deliverability + analytics.
CREATE TABLE IF NOT EXISTS email_events (
  id          TEXT PRIMARY KEY,
  resend_id   TEXT,
  event_type  TEXT NOT NULL, -- delivered, bounced, complained, opened, clicked
  recipient   TEXT NOT NULL,
  subject     TEXT,
  payload     TEXT,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_email_events_recipient
  ON email_events(recipient, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_events_type
  ON email_events(event_type, occurred_at DESC);

-- ── email_send_counters ─────────────────────────────────────────────────────
-- Used by the daily cost cron to alert when approaching Resend plan limits.
CREATE TABLE IF NOT EXISTS email_send_counters (
  period_month TEXT PRIMARY KEY, -- YYYY-MM
  count        INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── cost_alert_history ──────────────────────────────────────────────────────
-- Dedup ledger for cost alerts — each (metric, threshold, period_month) fires
-- at most once per month.
CREATE TABLE IF NOT EXISTS cost_alert_history (
  id           TEXT PRIMARY KEY,
  metric       TEXT NOT NULL,
  threshold    REAL NOT NULL,
  observed     REAL NOT NULL,
  period_month TEXT NOT NULL, -- YYYY-MM
  fired_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (metric, threshold, period_month)
);
CREATE INDEX IF NOT EXISTS idx_cost_alert_fired ON cost_alert_history(fired_at DESC);

-- ── failed_webhooks ────────────────────────────────────────────────────────
-- Dead-letter holding pen. Moved from compound-core to compound-audit (2026-05-28)
-- to keep webhook concerns colocated and protect core's 10 GB budget.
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

