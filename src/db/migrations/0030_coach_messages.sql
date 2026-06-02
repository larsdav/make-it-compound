-- Migration 0030: lightweight coach <-> client threaded messaging.
-- Apply to: compound-sessions  (NOT core)
-- Run: npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0030_coach_messages.sql
--
-- Why compound-sessions: highest-write of any coach surface (every
-- in-app message creates a row). Lives with session_notes + action_items
-- so compound-core's 10 GB budget is preserved for live app state.
--
-- Encryption note: plaintext is intentional. These messages are routine
-- coaching prompts ("nice job on the budget this week"). Anything
-- sensitive belongs in session_notes (which IS encrypted). Encrypting
-- every routine message would tank read performance + add zero security
-- value over the at-rest encryption Cloudflare already applies to D1.

CREATE TABLE IF NOT EXISTS coach_messages (
  id          TEXT PRIMARY KEY,
  coach_id    TEXT NOT NULL,
  client_id   TEXT NOT NULL,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('coach','client')),
  body        TEXT NOT NULL,
  read_at     TEXT,                                                       -- read by recipient
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS coach_messages_thread_idx
  ON coach_messages (coach_id, client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS coach_messages_unread_for_client_idx
  ON coach_messages (client_id, read_at)
  WHERE sender_role = 'coach';
CREATE INDEX IF NOT EXISTS coach_messages_unread_for_coach_idx
  ON coach_messages (coach_id, read_at)
  WHERE sender_role = 'client';
