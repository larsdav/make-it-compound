-- Migration 0013 — household scope + normalized pattern for category_rules.
-- Apply to: compound-core
--
-- category_rules has been per-user since day one, but every other
-- "user-corrects-something" surface (recurring_overrides, budgets, goals)
-- already shares across the household. Two spouses correcting the same
-- merchant shouldn't each have to re-teach the system.
--
-- Adds:
--   * household_id          — household-scoped rules (NULL = solo, owner-only)
--   * pattern_normalized    — deterministic key derived from `pattern` via
--                             lib/merchants/normalize.normalizeMerchant().
--                             Strips trailing order IDs / long digit runs so
--                             "AMZN MKTP US*1A2B3" and "AMZN MKTP US*9X8Y7"
--                             collapse to the same key. Stored on the row
--                             so SQL lookups are O(log n) instead of
--                             requiring every rule to be normalized at
--                             match time.
--
-- Backfill: pattern_normalized = UPPER(TRIM(pattern)) for existing rows.
-- That's the same form the manual-correction path was already writing,
-- so behavior is unchanged for current data. New writes go through
-- the JS normalize helper and get the richer cleanup.
--
-- Uniqueness: one rule per (scope, pattern_normalized). COALESCE picks
-- household_id when set, falling back to user_id for solo users — same
-- pattern as recurring_overrides (migration 0011).

ALTER TABLE category_rules ADD COLUMN household_id TEXT;
ALTER TABLE category_rules ADD COLUMN pattern_normalized TEXT;

-- Backfill pattern_normalized for pre-existing rows. UPPER(TRIM(...)) is
-- the exact form updateTransactionCategory was already writing as `pattern`,
-- so this preserves current matching behavior until rows are rewritten
-- through the new JS normalizer.
UPDATE category_rules
   SET pattern_normalized = UPPER(TRIM(pattern))
 WHERE pattern_normalized IS NULL;

-- Composite index for the hot read path: "all rules for this scope".
-- Per-household read in sync.ts queries by household_id when set,
-- per-user read for solo users — both covered.
CREATE INDEX IF NOT EXISTS idx_category_rules_household
  ON category_rules(household_id) WHERE household_id IS NOT NULL;

-- One rule per (scope, normalized pattern). COALESCE makes household_id
-- the scope key when present, user_id otherwise.
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_rules_scope_pattern
  ON category_rules (COALESCE(household_id, user_id), pattern_normalized);
