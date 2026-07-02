-- Migration 0116 — drop the orphaned plaid_item_errors table.
-- Apply to: compound-audit
--
-- The table's only reader/writer was lib/plaid/error-classifier.ts, a
-- fully-built parallel error-classification module that never gained a
-- production call site (the live path is classifyPlaidError in lib/plaid.ts).
-- The module was deleted as dead code in the 2026-07-01 production-readiness
-- remediation (audit finding PLAID-2), leaving the table written by nothing
-- and read by nothing — only the daily retention cron still pruned it (that
-- row is removed in the same change). Any rows it holds are >90d-pruned error
-- diagnostics with no compliance retention requirement.
--
-- If a Plaid error-history table is ever wanted again, design it against the
-- then-current classifier rather than resurrecting this schema.

DROP TABLE IF EXISTS plaid_item_errors;
