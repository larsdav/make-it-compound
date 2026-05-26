-- Migration 0031: coach proposes a goal; client accepts -> real goal row.
-- Apply to: compound-sessions  (NOT core)
-- Run: npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0031_coach_goal_proposals.sql
--
-- Why compound-sessions: proposal lifecycle is coach<->client interaction.
-- The accepted goal itself lives in compound-core.goals (which already
-- has FK constraints + UI integration); this table is just the proposal
-- ledger. Light-write but grouped with the other coach interaction
-- tables for organizational clarity.

CREATE TABLE IF NOT EXISTS coach_goal_proposals (
  id              TEXT PRIMARY KEY,
  coach_id        TEXT NOT NULL,
  client_id       TEXT NOT NULL,
  title           TEXT NOT NULL,
  rationale       TEXT,                      -- "why this matters" pitch
  target_cents    INTEGER NOT NULL,
  target_date     TEXT,                      -- YYYY-MM-DD or NULL
  emoji           TEXT,
  status          TEXT NOT NULL DEFAULT 'proposed'
                    CHECK (status IN ('proposed','accepted','declined','withdrawn')),
  accepted_goal_id TEXT,                     -- compound-core.goals.id after accept (app-validated, no FK)
  decided_at      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS coach_goal_proposals_client_status_idx
  ON coach_goal_proposals (client_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS coach_goal_proposals_coach_idx
  ON coach_goal_proposals (coach_id, status, created_at DESC);
