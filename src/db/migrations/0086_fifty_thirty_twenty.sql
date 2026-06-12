-- Migration 0086 — 50/30/20 budget method (Sprint 3).
-- Apply to: compound-core
--
-- 1. fifty_thirty_twenty_categories — per-user example transaction categories
--    inside each of the three buckets (needs / wants / savings). Seeded from
--    the onboarding defaults the user keeps; they are HINTS for the AI bucket
--    mapper, not envelope budgets (targets are percentages in method_data).
-- 2. fifty_thirty_twenty_mappings — transaction→bucket assignments (manual,
--    AI, or rule). Transactions live in the ledger DBs, so transaction_id is
--    application-enforced; category_id is a soft link to a row in (1) and may
--    be NULL (bucket known, sub-category not — still counts toward the
--    bucket's actual).
--
-- Percentages live in budget_setup.method_data (integers; $ targets are
-- derived from monthly_income_cents at read time — never stored).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0086_fifty_thirty_twenty.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0086_fifty_thirty_twenty.sql

CREATE TABLE IF NOT EXISTS fifty_thirty_twenty_categories (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bucket      TEXT NOT NULL CHECK (bucket IN ('needs','wants','savings')),
  name        TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_5320_categories_user   ON fifty_thirty_twenty_categories(user_id);
CREATE INDEX IF NOT EXISTS idx_5320_categories_bucket ON fifty_thirty_twenty_categories(user_id, bucket);

CREATE TABLE IF NOT EXISTS fifty_thirty_twenty_mappings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- transactions.id in the user's ledger DB — application-enforced.
  transaction_id  TEXT NOT NULL,
  bucket          TEXT NOT NULL CHECK (bucket IN ('needs','wants','savings')),
  -- Optional sub-category link; the bucket assignment survives category edits.
  category_id     TEXT REFERENCES fifty_thirty_twenty_categories(id) ON DELETE SET NULL,
  -- 'manual' | 'ai' | 'rule'. AI rows are flagged so a coach can tell
  -- model-assigned from user-confirmed.
  source          TEXT NOT NULL CHECK (source IN ('manual','ai','rule')),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One mapping per transaction per user (manual re-assign replaces the AI row).
CREATE UNIQUE INDEX IF NOT EXISTS idx_5320_mappings_user_txn ON fifty_thirty_twenty_mappings(user_id, transaction_id);
