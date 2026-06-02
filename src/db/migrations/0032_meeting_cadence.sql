-- Migration 0032: per-client meeting cadence + last/next session pointers.
-- Apply to: compound-sessions  (NOT core)
-- Run: npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0032_meeting_cadence.sql
--
-- Why compound-sessions: one row per (coach, client) — low growth, but
-- belongs with the rest of the coach<->client interaction data so the
-- daily cron only needs to bind one DB to schedule briefs.

CREATE TABLE IF NOT EXISTS coach_meeting_cadences (
  id                 TEXT PRIMARY KEY,
  coach_id           TEXT NOT NULL,
  client_id          TEXT NOT NULL,
  cadence            TEXT NOT NULL
                       CHECK (cadence IN ('weekly','biweekly','monthly','quarterly','off')),
  next_session_at    TEXT,                                                    -- ISO timestamp UTC
  last_brief_sent_at TEXT,                                                    -- dedup so cron sends one brief per session
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS coach_meeting_cadences_pair_unique
  ON coach_meeting_cadences (coach_id, client_id);
CREATE INDEX IF NOT EXISTS coach_meeting_cadences_next_session_idx
  ON coach_meeting_cadences (next_session_at);
