-- Migration 0051 — household-shared custom categories.
-- Apply to: compound-core
--
-- Until now categories were strictly per-user. When a partner joined a
-- household, any custom categories they had created weren't visible to the
-- other member, and vice-versa. They had to re-create the same categories
-- by hand, or just never use each other's custom buckets.
--
-- This migration adds `household_id` to `categories` — the same pattern
-- used by budgets/goals/debts in migration 0010. Semantics:
--
--   - household_id IS NOT NULL → every member of that household can read,
--     assign transactions to, and edit the category. `user_id` stays as
--     the creator/audit field.
--   - household_id IS NULL → owned solely by `user_id` (all existing rows,
--     and solo users going forward).
--
-- No backfill of existing rows. The application layer handles it in two ways:
--   1. `createCategory` now stamps household_id when the user is in a
--      household, so all new categories are automatically shared.
--   2. `syncCustomCategoriesOnHouseholdJoin` (called from
--      `redeemHouseholdInvitation`) migrates the new member's existing
--      custom categories into the household scope on join, deduplicating
--      by name so duplicate default categories (Groceries, etc.) stay
--      per-user rather than colliding.
--
-- Apply with:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0051_categories_household.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0051_categories_household.sql

ALTER TABLE categories ADD COLUMN household_id TEXT;

CREATE INDEX IF NOT EXISTS idx_categories_household
  ON categories (household_id)
  WHERE household_id IS NOT NULL;
