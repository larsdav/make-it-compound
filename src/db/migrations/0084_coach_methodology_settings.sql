-- Migration 0084 — coach methodology settings + zero-based budgeting (Sprint 2).
-- Apply to: compound-core
--
-- 1. coach_settings — one row per coach: the default budget method new clients
--    inherit, and whether clients may pick their own method.
-- 2. coach_connections.budget_method — per-client override set by the coach
--    (or stamped at invite redemption). NULL = no override; resolution order
--    lives in lib/budget-methods/resolve.ts.
-- 3. zero_based_categories — the client-defined envelope list for the
--    zero-based method (every dollar of income assigned to a category).
-- 4. zero_based_transaction_mappings — transaction→category assignments
--    (manual, AI, or rule). Transactions live in the ledger DBs, so the FK is
--    application-enforced for transaction_id; category_id is a real FK here.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0084_coach_methodology_settings.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0084_coach_methodology_settings.sql

CREATE TABLE IF NOT EXISTS coach_settings (
  id                    TEXT PRIMARY KEY,
  coach_id              TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  default_budget_method TEXT NOT NULL DEFAULT 'plan_ahead'
                          CHECK (default_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom')),
  -- 0 = coach's method always wins; 1 = client sees the picker with the
  -- coach's default pre-selected.
  allow_client_choice   INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Per-client override. NULL for every existing connection (no behavior change
-- on deploy — resolution falls through to the client's own budget_setup row).
ALTER TABLE coach_connections ADD COLUMN budget_method TEXT;

CREATE TABLE IF NOT EXISTS zero_based_categories (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  category_group        TEXT NOT NULL,
  monthly_budget_cents  INTEGER NOT NULL,
  sort_order            INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_zero_based_categories_user ON zero_based_categories(user_id);

CREATE TABLE IF NOT EXISTS zero_based_transaction_mappings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- transactions.id in the user's ledger DB — application-enforced.
  transaction_id  TEXT NOT NULL,
  category_id     TEXT NOT NULL REFERENCES zero_based_categories(id) ON DELETE CASCADE,
  -- 'manual' | 'ai' | 'rule'. AI rows are flagged so a coach can tell
  -- model-assigned from user-confirmed.
  source          TEXT NOT NULL CHECK (source IN ('manual','ai','rule')),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One mapping per transaction per user (manual re-assign replaces the AI row).
CREATE UNIQUE INDEX IF NOT EXISTS idx_zb_mappings_user_txn ON zero_based_transaction_mappings(user_id, transaction_id);
