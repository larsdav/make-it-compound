-- Migration 0070: deprecate coach_profiles.connection_code.
-- Apply to: compound-core
--
-- All application code reads/writes profiles.coach_connection_code exclusively.
-- SQLite cannot DROP COLUMN when the column has an inline UNIQUE constraint
-- (the auto-index blocks it). Structurally removing the column requires a full
-- table rebuild — deferred until a maintenance window justifies the churn.
-- For now: clear any stale values so the column is permanently empty and
-- any lingering unique-constraint conflicts are eliminated.

UPDATE coach_profiles SET connection_code = NULL WHERE connection_code IS NOT NULL;
