-- Migration 0002: Tax-category tagging
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0002_tax_categories.sql

-- Add tax deductibility hint to categories so year-end tax reports can
-- group transactions by IRS Schedule A / self-employed deduction type.
ALTER TABLE categories ADD COLUMN tax_line TEXT;
-- Examples: 'mortgage_interest', 'charitable', 'medical', 'state_taxes',
--           'business_expense', 'education', 'child_care', null (not deductible)

CREATE INDEX IF NOT EXISTS idx_categories_tax_line
  ON categories(user_id, tax_line) WHERE tax_line IS NOT NULL;
