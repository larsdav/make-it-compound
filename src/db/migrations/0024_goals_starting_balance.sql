-- Migration 0024 — goals.starting_balance_cents for account-linked progress.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0024_goals_starting_balance.sql
--      npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0024_goals_starting_balance.sql
--
-- Why: when a goal is linked to a real account (goals.account_id), progress
-- should be the BALANCE DELTA since the goal was created, not the manual
-- contributions ledger. Today goal.current_amount_cents is computed from
-- savings_goal_contributions, which double-counts when the user transfers
-- money into the linked account (the transfer pairing handles the budget
-- side, but the goal card stays at $0 because no manual contribution row
-- was written).
--
-- Storing the snapshot at goal creation makes the progress math obvious:
--   progress = max(0, account.current_balance_cents - starting_balance_cents)
--
-- Existing goals that already have an account_id but no snapshot get
-- starting = max(0, current_balance - current_amount_cents) — preserves
-- whatever progress was already recorded so we don't blow away history.

ALTER TABLE goals ADD COLUMN starting_balance_cents INTEGER;

-- Backfill for existing account-linked goals: derive a sensible starting
-- balance from the current state so progress remains continuous.
-- (No-op for goals where account_id IS NULL.)
UPDATE goals
SET starting_balance_cents = (
  SELECT COALESCE(a.current_balance_cents, 0) - goals.current_amount_cents
  FROM accounts a
  WHERE a.id = goals.account_id
)
WHERE goals.account_id IS NOT NULL
  AND goals.starting_balance_cents IS NULL;
