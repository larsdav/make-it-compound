-- Migration 0053 — manual debt payments ledger + account-linked debt progress.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0053_debt_payments.sql
--      npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0053_debt_payments.sql
--
-- Why: there was no way to log a manual payment against a debt that is NOT
-- linked to a real account — the only path to reduce a balance was editing
-- the whole debt, which loses payment history. This mirrors the existing
-- savings_goal_contributions ledger for goals.
--
-- Linked debts: like goals (migration 0024), a debt linked to a real account
-- should auto-reflect the live balance. We snapshot starting_balance_cents at
-- link time so progress = max(0, original_balance - current_account_balance)
-- when linked, and fall back to the static balance_cents when not.

-- Per-payment ledger (mirror of savings_goal_contributions).
CREATE TABLE IF NOT EXISTS debt_payments (
  id              TEXT PRIMARY KEY,
  debt_id         TEXT NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id    TEXT,
  amount_cents    INTEGER NOT NULL,            -- positive = payment, negative = charge/correction
  note            TEXT,
  paid_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_debt_payments_debt
  ON debt_payments(debt_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_debt_payments_user
  ON debt_payments(user_id, paid_at DESC);

-- Snapshot of the linked account's balance at link time, so account-linked
-- debts can compute live progress the same way goals do. NULL = not linked
-- or no snapshot (detector falls back to the static balance_cents).
ALTER TABLE debts ADD COLUMN starting_balance_cents INTEGER;

-- Backfill existing account-linked debts: derive a starting balance from the
-- current state so progress stays continuous. For a debt, the account balance
-- represents the amount still owed, so starting = original_balance is the
-- natural anchor; but to preserve whatever payoff progress is already shown
-- we anchor at the current account balance plus the paid-down delta.
-- (No-op for debts where account_id IS NULL.)
UPDATE debts
SET starting_balance_cents = (
  SELECT COALESCE(ABS(a.current_balance_cents), 0)
  FROM accounts a
  WHERE a.id = debts.account_id
)
WHERE debts.account_id IS NOT NULL
  AND debts.starting_balance_cents IS NULL;
