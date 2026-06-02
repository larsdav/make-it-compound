-- Migration 0021b — drop budget_reallocations from compound-core
-- Apply to: compound-core
-- (companion to 0021). Run ONLY on compound-core after the audit-side
-- backfill + deploy are verified.

DROP INDEX IF EXISTS idx_budget_reallocations_from_category;
DROP INDEX IF EXISTS idx_budget_reallocations_to_category;
DROP INDEX IF EXISTS idx_budget_reallocations_scope_month;
DROP TABLE IF EXISTS budget_reallocations;
