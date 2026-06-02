-- Migration 0010 — household-shared budgets, goals, debts.
-- Apply to: compound-core
--
-- Until now budgets/goals/debts were per-user. When two profiles joined a
-- household, each member maintained their own duplicate copies; the page
-- summed them for display, but editing the "household" budget meant
-- editing your own slice. That fights how families actually think about
-- shared money.
--
-- This migration adds `household_id` to each resource table. The new
-- semantics:
--
--   - If a row has `household_id` set, every member of that household can
--     read AND edit it. `user_id` becomes the AUDIT field — the person who
--     originally created the row.
--   - If `household_id` is NULL, the row is owned by `user_id` alone
--     (solo users with no household, or rows created before the user
--     joined a household).
--
-- Backfill is non-destructive: every existing row gets its creator's
-- current household_id stamped in. Solo users (no household) keep
-- household_id = NULL and continue behaving exactly as before.
--
-- Apply with:
--   wrangler d1 execute compound-core --remote \
--     --file=src/db/migrations/0010_shared_household_resources.sql

-- ── budgets ─────────────────────────────────────────────────────────────
ALTER TABLE budgets ADD COLUMN household_id TEXT;
CREATE INDEX IF NOT EXISTS budgets_household_id_idx ON budgets (household_id);

UPDATE budgets
   SET household_id = (SELECT household_id FROM profiles WHERE id = budgets.user_id)
 WHERE household_id IS NULL
   AND EXISTS (SELECT 1 FROM profiles WHERE id = budgets.user_id AND household_id IS NOT NULL);

-- ── goals ───────────────────────────────────────────────────────────────
ALTER TABLE goals ADD COLUMN household_id TEXT;
CREATE INDEX IF NOT EXISTS goals_household_id_idx ON goals (household_id);

UPDATE goals
   SET household_id = (SELECT household_id FROM profiles WHERE id = goals.user_id)
 WHERE household_id IS NULL
   AND EXISTS (SELECT 1 FROM profiles WHERE id = goals.user_id AND household_id IS NOT NULL);

-- ── debts ───────────────────────────────────────────────────────────────
ALTER TABLE debts ADD COLUMN household_id TEXT;
CREATE INDEX IF NOT EXISTS debts_household_id_idx ON debts (household_id);

UPDATE debts
   SET household_id = (SELECT household_id FROM profiles WHERE id = debts.user_id)
 WHERE household_id IS NULL
   AND EXISTS (SELECT 1 FROM profiles WHERE id = debts.user_id AND household_id IS NOT NULL);

-- ── savings_goal_contributions ──────────────────────────────────────────
ALTER TABLE savings_goal_contributions ADD COLUMN household_id TEXT;
CREATE INDEX IF NOT EXISTS savings_goal_contributions_household_id_idx ON savings_goal_contributions (household_id);

UPDATE savings_goal_contributions
   SET household_id = (SELECT household_id FROM profiles WHERE id = savings_goal_contributions.user_id)
 WHERE household_id IS NULL
   AND EXISTS (SELECT 1 FROM profiles WHERE id = savings_goal_contributions.user_id AND household_id IS NOT NULL);
