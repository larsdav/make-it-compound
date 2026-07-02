-- Migration 0115 — coach discussion points (session-prep flags).
-- Apply to: compound-sessions
--
-- Replaces the mobile coach screens' DEVICE-LOCAL 🔖 "discussion point"
-- flags (a coach marking a client's budget category or transaction to bring
-- up in the next session) with a synced store, so flags set while prepping
-- on the phone survive reinstalls and show up on the web dashboard during
-- the session.
--
-- Coach↔client INTERACTION data → compound-sessions (same home as messages /
-- action items / session notes, per the 0114 placement note). COACH-OWNED,
-- client-REFERENCED: keyed by coach_id as the sole writer; the client never
-- sees or writes these (coach-private workflow data, like session notes).
--
-- `label` / `detail` are display SNAPSHOTS taken at flag time (category name;
-- transaction description + amount/date) so the web card renders without
-- cross-DB joins and a rename/redaction after flagging can't break the list.
-- Flags are ephemeral prep notes — no updated_at, no soft delete; removing a
-- flag is a hard DELETE.
--
-- Apply command:
--   npx wrangler d1 execute compound-sessions      --remote --file=src/db/migrations/0115_coach_discussion_points.sql
--   npx wrangler d1 execute compound-sessions-dev  --remote --file=src/db/migrations/0115_coach_discussion_points.sql

CREATE TABLE IF NOT EXISTS coach_discussion_points (
  id         TEXT PRIMARY KEY,
  coach_id   TEXT NOT NULL,
  client_id  TEXT NOT NULL,
  item_type  TEXT NOT NULL CHECK (item_type IN ('category', 'transaction')),
  item_id    TEXT NOT NULL,
  label      TEXT NOT NULL,
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One flag per item per coach-client pair — the toggle upserts against this.
CREATE UNIQUE INDEX IF NOT EXISTS idx_discussion_points_item
  ON coach_discussion_points (coach_id, client_id, item_type, item_id);

-- Hot path: list all points for one client detail view.
CREATE INDEX IF NOT EXISTS idx_discussion_points_client
  ON coach_discussion_points (coach_id, client_id, created_at);
