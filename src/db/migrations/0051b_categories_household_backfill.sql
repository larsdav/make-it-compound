-- Backfill companion for migration 0051.
-- Apply to: compound-core
--
-- Stamps household_id on existing categories for users who are already
-- in a household. Only expense/income categories are synced (system kinds
-- transfer/interest/reward are per-user by design).
--
-- A category is only stamped when no OTHER member of the same household
-- already has a category with the same normalized name. This prevents
-- duplicate display of the seeded defaults ("Groceries", "Rent", etc.)
-- that every member has from signup — those stay per-user and are already
-- de-duped by getCategoriesForScope. Unique custom categories created by
-- one member get promoted into the shared household scope.
--
-- Apply AFTER 0051_categories_household.sql:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0051b_categories_household_backfill.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0051b_categories_household_backfill.sql

UPDATE categories
SET household_id = (
  SELECT p.household_id FROM profiles p WHERE p.id = categories.user_id LIMIT 1
)
WHERE household_id IS NULL
  AND kind IN ('expense', 'income')
  AND EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = categories.user_id AND p.household_id IS NOT NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM categories c2
    JOIN profiles p2 ON p2.id = c2.user_id
    JOIN profiles p1 ON p1.id = categories.user_id
    WHERE p2.household_id = p1.household_id
      AND p2.id != categories.user_id
      AND UPPER(TRIM(c2.name)) = UPPER(TRIM(categories.name))
  );
