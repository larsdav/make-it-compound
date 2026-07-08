-- compound-sessions D1 schema
-- Holds: coach<->client interaction data.
--   • session_notes              encrypted coach-private journal
--   • client_invitations         coach->client onboarding tokens
--   • coach_action_items         coach-assigned tasks per client (mig 0028)
--   • coach_messages             threaded in-app messaging (mig 0030)
--   • coach_goal_proposals       coach-drafted goal proposals (mig 0031)
--   • coach_meeting_cadences     per-pair meeting schedule (mig 0032)
--   • coach_assignments          between-session homework (mig 0102)
--   • coach_discussion_points    pinned client review items (mig 0115)
--
-- Lives separately from compound-core so coach interaction tables — which
-- grow linearly with engagement — never compete with core's 10 GB budget.
-- session_notes.note is AES-256-GCM ciphertext — same key used by Plaid tokens.
--
-- Cross-DB FKs: coach_id and client_id reference compound-core.profiles.
-- (No FK constraint enforced — D1 doesn't span databases.)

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
-- `token` stores the SHA-256 hex hash of the raw token, NOT the raw value.
-- Raw token only appears in the invite email URL; redeem hashes the URL token
-- before comparing. Matches the convention used in core.sql for invites +
-- household_invitations.
CREATE TABLE IF NOT EXISTS client_invitations (
  id                  TEXT PRIMARY KEY,
  coach_id            TEXT NOT NULL,
  invited_email       TEXT NOT NULL,
  personal_message    TEXT,
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','accepted','expired','revoked')),
  token               TEXT NOT NULL UNIQUE,  -- SHA-256 hex of the raw token
  expires_at          TEXT NOT NULL,
  accepted_at         TEXT,
  accepted_by_user_id TEXT,
  -- Snapshot of the coach's methodology settings at invite time (mig 0085).
  budget_method       TEXT,
  allow_client_choice INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_client_invitations_coach
  ON client_invitations(coach_id, status);
CREATE INDEX IF NOT EXISTS idx_client_invitations_email
  ON client_invitations(invited_email);
CREATE INDEX IF NOT EXISTS idx_client_invitations_pending_expires
  ON client_invitations(expires_at) WHERE status = 'pending';

-- ── coach_action_items (migration 0028) ─────────────────────────────────────
-- Coach-assigned tasks per client. Coach has full write access; client can
-- only read their own rows + flip status between 'open' and 'done'.
-- All access mediated through lib/coach/action-items.ts (double-scoped).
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
CREATE INDEX IF NOT EXISTS coach_action_items_coach_client_idx
  ON coach_action_items (coach_id, client_id, status, due_date);
CREATE INDEX IF NOT EXISTS coach_action_items_client_status_idx
  ON coach_action_items (client_id, status, due_date);

-- ── coach_messages (migration 0030) ─────────────────────────────────────────
-- Plaintext on purpose — see migration 0030 for rationale.
CREATE TABLE IF NOT EXISTS coach_messages (
  id          TEXT PRIMARY KEY,
  coach_id    TEXT NOT NULL,
  client_id   TEXT NOT NULL,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('coach','client')),
  body        TEXT NOT NULL,
  read_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS coach_messages_thread_idx
  ON coach_messages (coach_id, client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS coach_messages_unread_for_client_idx
  ON coach_messages (client_id, read_at) WHERE sender_role = 'coach';
CREATE INDEX IF NOT EXISTS coach_messages_unread_for_coach_idx
  ON coach_messages (coach_id, read_at) WHERE sender_role = 'client';

-- ── coach_goal_proposals (migration 0031) ───────────────────────────────────
-- Coach drafts a goal; client accepts -> creates a real compound-core.goals row.
CREATE TABLE IF NOT EXISTS coach_goal_proposals (
  id              TEXT PRIMARY KEY,
  coach_id        TEXT NOT NULL,
  client_id       TEXT NOT NULL,
  title           TEXT NOT NULL,
  rationale       TEXT,
  target_cents    INTEGER NOT NULL,
  target_date     TEXT,
  emoji           TEXT,
  status          TEXT NOT NULL DEFAULT 'proposed'
                    CHECK (status IN ('proposed','accepted','declined','withdrawn')),
  accepted_goal_id TEXT,
  decided_at      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS coach_goal_proposals_client_status_idx
  ON coach_goal_proposals (client_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS coach_goal_proposals_coach_idx
  ON coach_goal_proposals (coach_id, status, created_at DESC);

-- ── coach_meeting_cadences (migration 0032) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS coach_meeting_cadences (
  id                 TEXT PRIMARY KEY,
  coach_id           TEXT NOT NULL,
  client_id          TEXT NOT NULL,
  cadence            TEXT NOT NULL
                       CHECK (cadence IN ('weekly','biweekly','monthly','quarterly','off')),
  next_session_at    TEXT,
  last_brief_sent_at TEXT,
  -- Provenance of next_session_at: 'coach_manual' | 'calendly_embed' |
  -- 'calcom_embed' (NULL = never set / pre-0113). Set by booking ingest so an
  -- embed-driven pointer is distinguishable from a manual cadence edit.
  last_booking_source TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS coach_meeting_cadences_pair_unique
  ON coach_meeting_cadences (coach_id, client_id);
CREATE INDEX IF NOT EXISTS coach_meeting_cadences_next_session_idx
  ON coach_meeting_cadences (next_session_at);

-- ── coach_assignments (migration 0102) ──────────────────────────────────────
-- Between-session homework: titled, markdown-bodied tasks with a client-
-- writable response note. Coach writes everything except client_note;
-- client flips status + writes client_note only. All access mediated
-- through lib/coach/assignments.ts (double-scoped, like action items).
CREATE TABLE IF NOT EXISTS coach_assignments (
  id            TEXT PRIMARY KEY,
  coach_id      TEXT NOT NULL,
  client_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT,
  due_date      TEXT,
  status        TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','done','dismissed')),
  client_note   TEXT,
  completed_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coach_assignments_coach_client
  ON coach_assignments(coach_id, client_id, status);
CREATE INDEX IF NOT EXISTS idx_coach_assignments_client
  ON coach_assignments(client_id, status);

-- ── coach_discussion_points (migration 0115) ────────────────────────────────
-- Coach-pinned client review items (a category or a specific transaction) to
-- raise in the next session. One row per (coach, client, item) — re-pinning
-- the same item is idempotent via the unique index.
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
CREATE INDEX IF NOT EXISTS idx_discussion_points_client
  ON coach_discussion_points (coach_id, client_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_discussion_points_item
  ON coach_discussion_points (coach_id, client_id, item_type, item_id);
