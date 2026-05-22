-- Migration 0007: MFA recovery codes
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0007_mfa_recovery_codes.sql
--
-- Each row stores one PBKDF2-hashed recovery code for a user with TOTP
-- enrolled. Codes are issued in sets of 8 at enrollment time (and on
-- regeneration). Consumption marks `consumed_at`; rows are never deleted
-- so we keep an audit-friendly trail of which codes were used and when.
--
-- Regeneration deletes prior rows for the user inside a transaction and
-- inserts a fresh set.

CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  code_hash    TEXT NOT NULL,              -- PBKDF2-SHA256, "iterations.saltHex.hashHex"
  consumed_at  TEXT,                       -- ISO 8601 UTC, NULL = still valid
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Primary query: "give me this user's unused codes"
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user_unused
  ON mfa_recovery_codes(user_id)
  WHERE consumed_at IS NULL;

-- Secondary: audit-style queries by user, sorted by issue order
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user_created
  ON mfa_recovery_codes(user_id, created_at DESC);
