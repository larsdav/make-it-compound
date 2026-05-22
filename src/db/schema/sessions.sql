-- compound-sessions D1 schema
-- Holds: encrypted coach session notes + client invitation tokens.
-- session_notes.note is AES-256-GCM ciphertext — same key used by Plaid tokens.
--
-- Cross-DB FKs: coach_id and client_id reference compound-core.profiles.

PRAGMA foreign_keys = ON;

-- ── session_notes (encrypted at rest, coach-private) ────────────────────────
CREATE TABLE IF NOT EXISTS session_notes (
  id                        TEXT PRIMARY KEY,
  coach_id                  TEXT NOT NULL,
  client_id                 TEXT NOT NULL,
  note                      TEXT NOT NULL,  -- AES-256-GCM ciphertext
  -- UNUSED: scaffolded for a Workers AI session-summary feature that was
  -- never wired up. No code reads or writes this column. Safe to drop in
  -- a future migration. Kept in the schema for now because existing
  -- production rows may have stored values (unlikely, but the column
  -- exists in prod via the original create) and dropping a column in
  -- SQLite requires a full-table copy.
  session_summary_encrypted TEXT,
  session_date              TEXT NOT NULL,  -- YYYY-MM-DD
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_session_notes_coach_client
  ON session_notes(coach_id, client_id, session_date DESC);
CREATE INDEX IF NOT EXISTS idx_session_notes_coach_date
  ON session_notes(coach_id, session_date DESC);

-- ── client_invitations ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS client_invitations (
  id                  TEXT PRIMARY KEY,
  coach_id            TEXT NOT NULL,
  invited_email       TEXT NOT NULL,
  personal_message    TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','accepted','expired','revoked')),
  token               TEXT NOT NULL UNIQUE,
  expires_at          TEXT NOT NULL,
  accepted_at         TEXT,
  accepted_by_user_id TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_client_invitations_coach
  ON client_invitations(coach_id, status);
CREATE INDEX IF NOT EXISTS idx_client_invitations_email
  ON client_invitations(invited_email);
CREATE INDEX IF NOT EXISTS idx_client_invitations_pending_expires
  ON client_invitations(expires_at) WHERE status = 'pending';
