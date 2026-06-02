-- Migration 0057 — transaction → debt/goal auto-linking (compound-core).
-- Apply to: compound-core
--
-- A recurring transaction (e.g. a mortgage payment out of linked checking)
-- can be linked to a MANUAL target so each posted occurrence auto-applies:
--   • goal → a contribution row for the applied amount
--   • debt → a payment row decrementing the balance by the PRINCIPAL portion
--            (interest split out via the debt's APR)
-- 'account' is reserved in the CHECK for a later pass (direct manual-balance
-- adjustment has no ledger yet); only 'debt' + 'goal' are wired in code today.
--
-- Matching mirrors category_rules: entity_id (Plaid Enrich, preferred) then
-- normalized merchant pattern, household-scoped via COALESCE(household_id, user_id).
--
-- Apply to BOTH compound-core and compound-core-dev:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0057_transaction_links.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0057_transaction_links.sql

CREATE TABLE IF NOT EXISTS transaction_links (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id        TEXT,
  pattern_normalized  TEXT NOT NULL,                 -- normalizeMerchant() key
  entity_id           TEXT,                          -- Plaid Enrich entity (preferred match key)
  target_kind         TEXT NOT NULL
                        CHECK (target_kind IN ('debt','goal','account')),
  target_id           TEXT NOT NULL,                 -- debts.id / goals.id (app-maintained FK)
  apply_mode          TEXT NOT NULL DEFAULT 'full'
                        CHECK (apply_mode IN ('full','fixed','principal')),
  fixed_amount_cents  INTEGER,                        -- required when apply_mode='fixed' (escrow-stripped P+I)
  active              INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One active link per (scope, pattern, target). Re-linking the same merchant
-- to the same target is idempotent; a payment can still feed multiple distinct
-- targets via multiple rows.
CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_links_scope_pattern_target
  ON transaction_links (COALESCE(household_id, user_id), pattern_normalized, target_kind, target_id)
  WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_txn_links_scope_lookup
  ON transaction_links (COALESCE(household_id, user_id)) WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_txn_links_entity
  ON transaction_links (COALESCE(household_id, user_id), entity_id)
  WHERE entity_id IS NOT NULL AND active = 1;

-- Idempotency key for auto-applied ledger rows: the source transaction's
-- STABLE Plaid id (rowIds in sync are regenerated per run, so we key on
-- plaid_transaction_id which is unique + stable for a posted transaction).
-- Cross-DB reference (transactions live in compound-ledger) — no FK, the app
-- layer maintains integrity, same as transaction_splits.
ALTER TABLE debt_payments              ADD COLUMN source_transaction_id TEXT;
ALTER TABLE savings_goal_contributions ADD COLUMN source_transaction_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_debt_payments_source
  ON debt_payments (source_transaction_id) WHERE source_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_contrib_source
  ON savings_goal_contributions (source_transaction_id) WHERE source_transaction_id IS NOT NULL;
