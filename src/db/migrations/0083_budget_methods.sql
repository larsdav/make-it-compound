-- Migration 0083 — budget methods (Sprint 1: Plan Ahead).
-- Apply to: compound-core
--
-- Turns the budget method into a first-class concept. One budget_setup row
-- per user records WHICH methodology they budget with ('plan_ahead' |
-- 'zero_based' | 'fifty_thirty_twenty' | 'custom') plus method-specific
-- fields in the method_data JSON column. Queryable shared concepts get their
-- own tables: sinking_funds and fixed_bills feed coach reports and summary
-- queries, so they are NOT folded into the JSON.
--
-- For Plan Ahead, method_data carries:
--   { daytoday_budget_cents, fixed_total_cents, sinking_total_cents }
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0083_budget_methods.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0083_budget_methods.sql

CREATE TABLE IF NOT EXISTS budget_setup (
  id                   TEXT PRIMARY KEY,
  -- UNIQUE: one live setup per user; setup_version is for future method
  -- migrations, not parallel rows. Upserts key on user_id.
  user_id              TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  budget_method        TEXT NOT NULL
                         CHECK (budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom')),
  setup_version        INTEGER NOT NULL DEFAULT 1,
  monthly_income_cents INTEGER,
  method_data          TEXT NOT NULL DEFAULT '{}',
  completed_at         TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_budget_setup_method ON budget_setup(budget_method);

CREATE TABLE IF NOT EXISTS sinking_funds (
  id                          TEXT PRIMARY KEY,
  user_id                     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                        TEXT NOT NULL,
  monthly_contribution_cents  INTEGER NOT NULL,
  annual_target_cents         INTEGER NOT NULL,
  saved_to_date_cents         INTEGER NOT NULL DEFAULT 0,
  created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_sinking_funds_user ON sinking_funds(user_id);

CREATE TABLE IF NOT EXISTS fixed_bills (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  merchant_name      TEXT NOT NULL,
  amount_cents       INTEGER NOT NULL,
  due_day            INTEGER CHECK (due_day IS NULL OR (due_day >= 1 AND due_day <= 31)),
  source_account_id  TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_fixed_bills_user ON fixed_bills(user_id);
