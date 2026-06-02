-- Migration 0065 — declared pre-tax monthly contributions (compound-core).
-- Apply to: compound-core
--
-- The FI engine ([[lib/freedom]]) derives the monthly wealth contribution as
-- (take-home income − spending). Take-home income is NET — it's measured from
-- deposits that actually land in the bank ([[lib/income]]). That means money
-- deferred BEFORE the paycheck lands — 401(k), HSA, pre-tax insurance,
-- employer match — is invisible to the contribution figure, so Years-to-FI
-- reads later than reality for disciplined pre-tax savers.
--
-- This optional, hand-entered column lets the user declare that pre-paycheck
-- saving so it can be added back into the monthly contribution. It does NOT
-- affect the FI *number* (which is spending-based, and correct net-of-tax).
-- NULL = not provided → engine behaves exactly as before.
--
-- Apply to BOTH compound-core and compound-core-dev:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0065_profile_pretax_contributions.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0065_profile_pretax_contributions.sql

ALTER TABLE profiles ADD COLUMN monthly_pretax_contributions_cents INTEGER;
