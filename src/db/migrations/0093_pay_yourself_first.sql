-- Migration 0093 — Pay Yourself First budget method (Sprint 6).
-- Apply to: compound-core
--
-- PYF itself needs NO new tables: the savings target lives in
-- budget_setup.method_data (savings_target_type/value + the derived
-- savings_target_cents / available_to_spend_cents, recomputed on every save).
--
-- The one queryable concept is the "flag for coach review" action on a
-- transaction — a light per-transaction marker, same cross-DB shape as the
-- 50/30/20 mappings table (transactions live in the ledger DBs, so
-- transaction_id is application-enforced). Client-owned data read by the
-- coach roster/detail; review clears via reviewed_at (never deleted, so the
-- coach's session history keeps its agenda items).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0093_pay_yourself_first.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0093_pay_yourself_first.sql

CREATE TABLE IF NOT EXISTS pyf_flagged_transactions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- transactions.id in the user's ledger DB — application-enforced.
  transaction_id  TEXT NOT NULL,
  flagged_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- Set when the coach marks the flag reviewed (audited); NULL = open.
  reviewed_at     TEXT,
  reviewed_by     TEXT
);

-- One flag per transaction per user (re-flagging re-opens the same row).
CREATE UNIQUE INDEX IF NOT EXISTS idx_pyf_flags_user_txn ON pyf_flagged_transactions(user_id, transaction_id);
CREATE INDEX IF NOT EXISTS idx_pyf_flags_user_open ON pyf_flagged_transactions(user_id, reviewed_at);
