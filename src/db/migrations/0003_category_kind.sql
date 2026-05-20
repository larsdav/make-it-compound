-- Migration 0003: Category kind (transfer / interest separation)
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0003_category_kind.sql

-- Why: today a credit-card payment from checking is counted as spending again
-- (the original purchases were already categorized when the card swiped), and
-- interest charges are buried in generic categories so we can't surface a
-- "you paid $X in interest last year" number. The `kind` column lets us:
--   • exclude `kind = 'transfer'` rows from spending totals (no double count)
--   • aggregate `kind = 'interest'` rows separately for the new /app/interest page
ALTER TABLE categories ADD COLUMN kind TEXT NOT NULL DEFAULT 'expense';
-- Valid values (enforced in app layer because SQLite ADD COLUMN does not
-- support CHECK constraints retroactively): expense, income, transfer, interest

CREATE INDEX IF NOT EXISTS idx_categories_kind ON categories(user_id, kind)
  WHERE kind != 'expense';
