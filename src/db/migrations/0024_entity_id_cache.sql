-- Migration 0024 (compound-cache slice) — entity-keyed categorization.
-- See the omnibus 0024_entity_id_categorization.sql for full rationale.
--
-- Apply to: compound-cache + compound-cache-dev
--   npx wrangler d1 execute compound-cache     --remote --file=src/db/migrations/0024_entity_id_cache.sql
--   npx wrangler d1 execute compound-cache-dev --remote --file=src/db/migrations/0024_entity_id_cache.sql

ALTER TABLE merchant_intelligence ADD COLUMN entity_id              TEXT;
ALTER TABLE merchant_intelligence ADD COLUMN counterparty_entity_id TEXT;

CREATE INDEX IF NOT EXISTS idx_merchant_intelligence_entity
  ON merchant_intelligence(entity_id) WHERE entity_id IS NOT NULL;
