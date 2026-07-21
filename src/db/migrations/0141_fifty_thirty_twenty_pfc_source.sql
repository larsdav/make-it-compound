-- Apply to: compound-core

-- Expand fifty_thirty_twenty_mappings.source CHECK to add 'pfc' — a new
-- pre-AI mapping pass (lib/budget-methods/fifty-thirty-twenty/categorize.ts)
-- applies a static Plaid personal_finance_category -> needs/wants mapping
-- (lib/budget-methods/fifty-thirty-twenty/pfc-mapping.ts) when Plaid's own
-- confidence_level is VERY_HIGH, skipping the Workers AI call entirely for
-- that transaction. Mirrors the general transaction flow's existing
-- category_source='pfc' value (lib/categories/pfc-mapping.ts) — this is the
-- 50/30/20-bucket equivalent. zero_based/envelope/custom buckets are
-- user-defined (no fixed taxonomy), so this lever applies to 50/30/20 only.
--
-- SQLite can't ALTER a CHECK constraint in place — table recreated in place.

CREATE TABLE fifty_thirty_twenty_mappings_new (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,
  bucket          TEXT NOT NULL CHECK (bucket IN ('needs','wants','savings')),
  category_id     TEXT REFERENCES fifty_thirty_twenty_categories(id) ON DELETE SET NULL,
  source          TEXT NOT NULL CHECK (source IN ('manual','ai','rule','pfc')),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO fifty_thirty_twenty_mappings_new SELECT * FROM fifty_thirty_twenty_mappings;

DROP INDEX IF EXISTS idx_5320_mappings_user_txn;
DROP INDEX IF EXISTS idx_5320_mappings_user_bucket;
DROP TABLE fifty_thirty_twenty_mappings;
ALTER TABLE fifty_thirty_twenty_mappings_new RENAME TO fifty_thirty_twenty_mappings;

CREATE UNIQUE INDEX IF NOT EXISTS idx_5320_mappings_user_txn ON fifty_thirty_twenty_mappings(user_id, transaction_id);
CREATE INDEX IF NOT EXISTS idx_5320_mappings_user_bucket
  ON fifty_thirty_twenty_mappings(user_id, bucket);
