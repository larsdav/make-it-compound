-- Migration 0094 — zero-based category soft delete (Gap 13: edit budget targets).
-- Apply to: compound-core
--
-- /app/settings/budget lets a zero-based user delete a category AFTER setup.
-- Mappings reference categories with ON DELETE CASCADE, so a hard delete would
-- destroy the transaction history attached to the category. Instead the editor
-- soft-deletes (stamps deleted_at); mappings stay in place and the month-spend
-- aggregation treats transactions mapped to a deleted category as unmapped
-- ("needs recategorization"). Hard deletes remain only in the pre-completion
-- onboarding clean-replace and method force_reset, where dropping mappings is
-- the intended outcome.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0094_zero_based_soft_delete.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0094_zero_based_soft_delete.sql

ALTER TABLE zero_based_categories ADD COLUMN deleted_at TEXT;
