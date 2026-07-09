-- Migration 0126 — Compound Wrapped public share links (growth WS-14 follow-on).
-- Apply to: compound-core
--
-- Opt-in, revocable public share of a user's Wrapped year-in-review
-- (/wrapped/share/<token>). The row stores a FROZEN, WHITELISTED snapshot
-- (JSON, shape pinned by wrappedShareSnapshotSchema in
-- lib/mutations/wrapped-share.ts) captured at share time — the public page
-- renders ONLY this stored snapshot, never re-derives, so later data changes
-- can't leak. The whitelist is counts/percentages/booleans/method label only:
-- NEVER dollar amounts, account/institution names, merchant names, or
-- category names.
--
-- id doubles as the share token: 64 hex chars from crypto randomBytes(32) —
-- unguessable. Revoke stamps revoked_at (rows are history, never deleted);
-- the public page 404s on revoked/unknown tokens. Re-sharing after a revoke
-- inserts a fresh row with a fresh token (rotation) — the partial unique
-- index allows at most ONE active share per (user, year).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0126_wrapped_shares.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0126_wrapped_shares.sql

CREATE TABLE IF NOT EXISTS wrapped_shares (
  id          TEXT PRIMARY KEY,   -- the share token (64 hex chars, crypto random)
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  year        INTEGER NOT NULL,
  snapshot    TEXT NOT NULL,      -- frozen whitelisted JSON (wrappedShareSnapshotSchema)
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_wrapped_shares_user_year
  ON wrapped_shares(user_id, year);

-- At most one ACTIVE (non-revoked) share per (user, year).
CREATE UNIQUE INDEX IF NOT EXISTS idx_wrapped_shares_active
  ON wrapped_shares(user_id, year) WHERE revoked_at IS NULL;
