-- Migration 0024 (compound-core slice) — entity-keyed categorization.
-- See the omnibus 0024_entity_id_categorization.sql for full rationale.
--
-- Apply to: compound-core + compound-core-dev
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0024_entity_id_core.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0024_entity_id_core.sql

ALTER TABLE category_rules ADD COLUMN entity_id              TEXT;
ALTER TABLE category_rules ADD COLUMN counterparty_entity_id TEXT;

CREATE INDEX IF NOT EXISTS idx_category_rules_scope_entity
  ON category_rules (COALESCE(household_id, user_id), entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_category_rules_scope_entity_unique
  ON category_rules (COALESCE(household_id, user_id), entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;
