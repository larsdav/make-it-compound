-- Migration 0024 (compound-ledger slice) — entity-keyed categorization.
-- See the omnibus 0024_entity_id_categorization.sql for full rationale.
--
-- Apply to: compound-ledger + compound-ledger-dev
--   npx wrangler d1 execute compound-ledger     --remote --file=src/db/migrations/0024_entity_id_ledger.sql
--   npx wrangler d1 execute compound-ledger-dev --remote --file=src/db/migrations/0024_entity_id_ledger.sql

ALTER TABLE transactions ADD COLUMN merchant_entity_id     TEXT;
ALTER TABLE transactions ADD COLUMN counterparty_entity_id TEXT;

CREATE INDEX IF NOT EXISTS idx_transactions_user_entity
  ON transactions(user_id, merchant_entity_id)
  WHERE merchant_entity_id IS NOT NULL;
