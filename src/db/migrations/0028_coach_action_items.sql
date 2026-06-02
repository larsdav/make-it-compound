-- Migration 0028: coach-assigned action items per client.
-- Apply to: compound-sessions  (NOT core — see CLAUDE.md "D1 splits")
-- Run: npx wrangler d1 execute compound-sessions --remote --file=src/db/migrations/0028_coach_action_items.sql
--
-- Why compound-sessions: this table is coach<->client interaction data
-- that grows linearly with usage (every coaching engagement creates
-- ~5-20 action items/month). Lives alongside session_notes + the new
-- coach_messages / coach_meeting_cadences / coach_goal_proposals
-- tables so compound-core stays under its 10 GB runway.
--
-- Access model: app-layer only (D1 has no RLS).
--   • Coach (coach_id) — full read/write.
--   • Client (client_id) — read-only of own rows + flip status open<->done.
--   • All access mediated through lib/coach/action-items.ts which double-
--     scopes every query.

CREATE TABLE IF NOT EXISTS coach_action_items (
  id            TEXT PRIMARY KEY,
  coach_id      TEXT NOT NULL,
  client_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  detail        TEXT,
  due_date      TEXT,                    -- YYYY-MM-DD or NULL
  status        TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','done','dismissed')),
  completed_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Primary read path: coach loading "open items for this client".
CREATE INDEX IF NOT EXISTS coach_action_items_coach_client_idx
  ON coach_action_items (coach_id, client_id, status, due_date);

-- Client reads their own open items.
CREATE INDEX IF NOT EXISTS coach_action_items_client_status_idx
  ON coach_action_items (client_id, status, due_date);
