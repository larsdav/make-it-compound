-- Migration 0027 — drop the dead `transactions.category` text column.
-- Apply to: compound-ledger
--
-- The column was the original AI-categorization output (the chosen
-- category NAME as a string). Once category_id (FK to categories) was
-- introduced, the text column became redundant — every read goes
-- through the FK join, and the only consumer (lib/ai/reengage.ts) was
-- migrated to GROUP BY category_id in the earlier audit cleanup.
--
-- D1 runs SQLite ≥ 3.42 which supports ALTER TABLE DROP COLUMN. Safe.
--
-- Apply: compound-ledger + compound-ledger-dev
--   npx wrangler d1 execute compound-ledger     --remote --file=src/db/migrations/0027_drop_transactions_category_text.sql
--   npx wrangler d1 execute compound-ledger-dev --remote --file=src/db/migrations/0027_drop_transactions_category_text.sql

ALTER TABLE transactions DROP COLUMN category;
