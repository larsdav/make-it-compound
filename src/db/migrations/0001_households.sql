-- Migration 0001: Household membership
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0001_households.sql

-- Add household FK columns to profiles.
-- SQLite does not support ADD COLUMN IF NOT EXISTS — run once; safe to retry
-- only if both columns are confirmed absent (check via .schema profiles first).
ALTER TABLE profiles ADD COLUMN household_id   TEXT;
ALTER TABLE profiles ADD COLUMN household_role TEXT NOT NULL DEFAULT 'member'
  CHECK (household_role IN ('owner','member'));

CREATE INDEX IF NOT EXISTS idx_profiles_household ON profiles(household_id) WHERE household_id IS NOT NULL;

-- households
CREATE TABLE IF NOT EXISTS households (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  owner_id   TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_households_owner ON households(owner_id);

-- household_invitations
CREATE TABLE IF NOT EXISTS household_invitations (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  invited_email TEXT NOT NULL,
  invited_by    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  token         TEXT NOT NULL UNIQUE,
  expires_at    TEXT NOT NULL,
  accepted_at   TEXT,
  accepted_by   TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_household_inv_household ON household_invitations(household_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_household_inv_email     ON household_invitations(invited_email);
CREATE INDEX IF NOT EXISTS idx_household_inv_pending   ON household_invitations(expires_at) WHERE accepted_at IS NULL;
