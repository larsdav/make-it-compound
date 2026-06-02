-- Migration 0060 — fix transfer-category `kind` (compound-core).
-- Apply to: compound-core
--
-- Bug: `seedDefaultCategories` never set `categories.kind`, so it fell to the
-- schema default 'expense'. The default "Savings Transfer" category (and the
-- commonly hand-added "Investment Transfer" / "Account transfer") therefore
-- shipped as kind='expense'. The savings-rate + cash-flow aggregates exclude
-- only kind='transfer' rows (via transferExclusionClause), so money moved into
-- savings/investments was counted as SPENDING — suppressing every affected
-- user's savings rate and, in the worst case, pushing it negative even in a
-- month where they saved.
--
-- This flips the transfer-semantic default categories to kind='transfer' so
-- the exclusion logic catches them. Scoped to the exact default/common names
-- and only rows still mis-set to 'expense', so it's idempotent and won't touch
-- a user's genuine expense categories. Users who renamed their transfer
-- category will need a manual re-classify (acceptable — no reliable signal).
--
-- The code seed (lib/onboarding/default-categories.ts) is fixed in the same
-- change so NEW users are seeded correctly; this migration repairs existing rows.
--
-- Apply to BOTH compound-core and compound-core-dev:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0060_fix_transfer_category_kind.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0060_fix_transfer_category_kind.sql

UPDATE categories
SET kind = 'transfer'
WHERE kind = 'expense'
  AND is_income = 0
  AND name IN ('Savings Transfer', 'Investment Transfer', 'Account transfer');
