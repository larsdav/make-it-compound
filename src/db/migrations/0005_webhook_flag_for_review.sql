-- Migration 0005: webhook_events.flagged_for_review_at
-- Apply to: compound-audit
-- Run: npx wrangler d1 execute compound-audit --remote --file=src/db/migrations/0005_webhook_flag_for_review.sql

-- Webhook events in terminal-but-not-successful states (failed, dead_letter)
-- or stuck in 'received' for too long should be flagged for ops review at
-- 90 days, NOT silently archived/deleted like processed events. The daily
-- cron sets `flagged_for_review_at`; admin tools can list rows where this
-- is non-null and `received_at` is old.
ALTER TABLE webhook_events ADD COLUMN flagged_for_review_at TEXT;

-- Partial index — only flagged rows are interesting; keeps the index tiny
-- as the bulk of the table is in 'processed' state.
CREATE INDEX IF NOT EXISTS idx_webhook_events_flagged
  ON webhook_events(flagged_for_review_at)
  WHERE flagged_for_review_at IS NOT NULL;
