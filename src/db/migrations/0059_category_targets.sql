-- Migration 0059 — category targets / sinking funds (compound-core).
-- Apply to: compound-core
--
-- A standing savings goal attached to a budget CATEGORY: "save $1,200 for
-- Holiday Gifts by December." Distinct from `goals` (standalone savings goals
-- with their own balance) and from `budgets` (per-month limits): a target is a
-- single per-category aspiration that drives a *suggested monthly set-aside*.
--
-- Progress is read from the category's existing rollover carry (budgets.
-- rollover_cents) — the rollover mechanism IS how this app accumulates a
-- sinking fund, so a target doesn't need its own balance ledger. The target
-- just supplies the goal amount + (optional) deadline so the UI can compute
-- "set aside $X/mo to get there." target_date NULL = open-ended (no deadline,
-- no monthly suggestion, progress still tracked).
--
-- Household-scoped exactly like budgets/transaction_links: one target per
-- (scope, category) via a COALESCE(household_id, user_id) expression index.
--
-- Apply to BOTH compound-core and compound-core-dev:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0059_category_targets.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0059_category_targets.sql

CREATE TABLE IF NOT EXISTS category_targets (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id  TEXT,
  category_id   TEXT NOT NULL,
  target_cents  INTEGER NOT NULL,
  target_date   TEXT,                              -- YYYY-MM-DD, NULL = open-ended
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One target per category per scope; re-saving the same category updates in place.
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_targets_scope_cat
  ON category_targets (COALESCE(household_id, user_id), category_id);
