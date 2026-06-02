-- Migration 0026 — category_source enum on transactions.
-- Apply to: compound-ledger
--
-- `ai_confidence` has drifted: it carries the confidence value from
-- ANY categorization path (rule/PFC/AI), not just AI. Adding an explicit
-- `category_source` column lets the UI display "you set this" vs "Plaid
-- suggests" vs "AI guess" without overloading confidence.
--
-- Values:
--   'system' — detectSystemCategory (interest, transfers, CC payments)
--   'rule'   — category_rules hit (entity- or pattern-keyed)
--   'pfc'    — Plaid PFC mapping
--   'ai'     — Workers AI fallback
--   'user'   — manually set by the user
--   NULL     — uncategorized (no category_id either)
--
-- Apply: compound-ledger + compound-ledger-dev
--   npx wrangler d1 execute compound-ledger     --remote --file=src/db/migrations/0026_category_source.sql
--   npx wrangler d1 execute compound-ledger-dev --remote --file=src/db/migrations/0026_category_source.sql

ALTER TABLE transactions ADD COLUMN category_source TEXT
  CHECK (category_source IN ('system','rule','pfc','ai','user') OR category_source IS NULL);
