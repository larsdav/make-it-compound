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

-- (plaid_item_errors used to live here — error history for a retry
-- classifier that was deleted as dead code with zero call sites. The table
-- was DROPPED by migration 0116 on 2026-07-01; design any future Plaid
-- error-history table against the then-current classifier instead.)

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
-- Nightly retention sweep filters + sorts on received_at alone (migration 0131).
CREATE INDEX IF NOT EXISTS idx_email_events_received
  ON email_events(received_at);

-- ── email_send_counters ─────────────────────────────────────────────────────
-- Used by the daily cost cron to alert when approaching Resend plan limits.
CREATE TABLE IF NOT EXISTS email_send_counters (
  period_month TEXT PRIMARY KEY, -- YYYY-MM
  count        INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── coach_nurture_enrollments (migration 0125) ─────────────────────────────
-- One row per coach-toolkit LEAD (not app user) driving the 5-email nurture
-- drip (day 0/3/7/14/21 — outreach/templates/nurture-sequence.md), sent by
-- src/workers/cron/coach-nurture.ts via the EMAIL_QUEUE Resend path. Stamps,
-- never deletes: re-signup never re-enrolls (ON CONFLICT(email) DO NOTHING);
-- unsubscribe (/unsubscribe?channel=coach_nurture, token below) stamps
-- unsubscribed_at; step 5 stamps completed_at. unsubscribe_token is 48-hex
-- random, same format as profiles.unsubscribe_token.
CREATE TABLE IF NOT EXISTS coach_nurture_enrollments (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE,
  first_name        TEXT,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  enrolled_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_step_sent    INTEGER NOT NULL DEFAULT 0 CHECK (last_step_sent BETWEEN 0 AND 5),
  last_sent_at      TEXT,
  unsubscribed_at   TEXT,
  completed_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_coach_nurture_active
  ON coach_nurture_enrollments (enrolled_at)
  WHERE unsubscribed_at IS NULL AND completed_at IS NULL;

-- ── coach_reengagement_enrollments (migration 0135) ─────────────────────────
-- One row per /coaches/apply APPLICANT (marketing-plan Track A2) driving the
-- 3-email re-engagement drip (day 3/10/21 after application —
-- outreach/templates/reengagement-sequence.md), sent by
-- src/workers/cron/coach-reengagement.ts via the EMAIL_QUEUE Resend path IF
-- the coach still has no coach_subscriptions row (checked in compound-core
-- via user_id at send time; rejected/deleted applicants are terminal skips).
-- Same lifecycle as coach_nurture_enrollments: stamps, never deletes;
-- re-application never re-enrolls (ON CONFLICT(email) DO NOTHING);
-- unsubscribe (/unsubscribe?channel=coach_reengagement, token below) stamps
-- unsubscribed_at; step 3 (or a terminal skip) stamps completed_at.
CREATE TABLE IF NOT EXISTS coach_reengagement_enrollments (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  email             TEXT NOT NULL UNIQUE,
  first_name        TEXT,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  enrolled_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_step_sent    INTEGER NOT NULL DEFAULT 0 CHECK (last_step_sent BETWEEN 0 AND 3),
  last_sent_at      TEXT,
  unsubscribed_at   TEXT,
  completed_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_coach_reengagement_active
  ON coach_reengagement_enrollments (enrolled_at)
  WHERE unsubscribed_at IS NULL AND completed_at IS NULL;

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

-- ── budget_reallocations ────────────────────────────────────────────────────
-- Append-only audit log of inter-category fund moves ("cover from another
-- category"). The budgets table reflects the post-move amounts; this table
-- records the move itself for history + auditability. Moved from compound-core
-- to compound-audit by migrations 0021 + 0021b (2026-05-28) to keep it beside
-- the other audit records and off core's 10 GB budget.
CREATE TABLE IF NOT EXISTS budget_reallocations (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  household_id      TEXT,
  month             TEXT NOT NULL,
  from_category_id  TEXT NOT NULL,
  to_category_id    TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  note              TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_scope_month
  ON budget_reallocations(COALESCE(household_id, user_id), month);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_to_category
  ON budget_reallocations(to_category_id, month);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_from_category
  ON budget_reallocations(from_category_id, month);

