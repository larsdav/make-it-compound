-- Migration 0018 — sub-monthly recurring cadences.
-- Apply to: compound-core
--
-- Migration 0012 added frequency_months for quarterly / semi-annual / annual
-- overrides. That's still right for anything monthly+. But it can't express
-- "every 7 days" (a weekly daycare Venmo, a biweekly paycheck, etc), and
-- forcing those onto a months column would either silently round to monthly
-- or require fractional months — both lossy.
--
-- This migration adds frequency_days as an alternative override key. The
-- two are mutually exclusive at the application layer:
--   - frequency_days SET  → use this; frequency_months is ignored
--   - frequency_months SET → use this; frequency_days is ignored
--   - neither SET → fall back to detector default (1 month)
--
-- We don't ADD a CHECK constraint enforcing mutual exclusion because D1
-- doesn't support ALTER TABLE ADD CONSTRAINT and rewriting the table costs
-- a full copy. The lib enforces it on every write path.

ALTER TABLE recurring_overrides ADD COLUMN frequency_days INTEGER;
