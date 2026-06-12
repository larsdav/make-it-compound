-- Migration 0102 — coach homework assignments.
-- Apply to: compound-sessions
--
-- Between-session homework a coach assigns to a client: a titled,
-- markdown-bodied task with an optional due date, a done/open status the
-- client flips, and a client-writable response note ("how did it go").
-- Distinct from coach_action_items (short checklist lines) by carrying
-- CONTENT — the body is the lesson/instructions, up to 20k chars.
--
-- Access model mirrors action items: coach writes everything except
-- client_note; client flips status and writes client_note only. V1 is
-- text — video/curriculum stays on Teachable (Out of Scope holds).
--
-- Behavioral contract: specs/coach-platform.md §Homework assignments.
--
-- Apply command:
--   npx wrangler d1 execute compound-sessions      --remote --file=src/db/migrations/0102_coach_assignments.sql
--   npx wrangler d1 execute compound-sessions-dev  --remote --file=src/db/migrations/0102_coach_assignments.sql

CREATE TABLE IF NOT EXISTS coach_assignments (
  id            TEXT PRIMARY KEY,
  coach_id      TEXT NOT NULL,
  client_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  -- Markdown instructions/lesson body (≤20k chars, app-enforced).
  body          TEXT,
  due_date      TEXT,            -- YYYY-MM-DD
  status        TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','done','dismissed')),
  -- Client's response ("here's what I did / learned") — client-writable.
  client_note   TEXT,
  completed_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_coach_assignments_coach_client
  ON coach_assignments(coach_id, client_id, status);
CREATE INDEX IF NOT EXISTS idx_coach_assignments_client
  ON coach_assignments(client_id, status);
