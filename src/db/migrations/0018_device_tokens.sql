-- Migration 0018 — device tokens for native push (iOS APNs via FCM + Android FCM).
-- Apply to: compound-core
--
-- Backs `/api/devices/register` + `/api/devices/unregister`. The mobile app
-- registers its FCM/APNs token here on launch and on token rotation; the
-- web app never writes to this table. The notification dispatcher
-- (`lib/notifications/push.ts`) reads from it when a new `notifications`
-- row is inserted, falls silent when the user has no tokens (web-only user).
--
-- Apply to: compound-core
-- Run:
--   npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0018_device_tokens.sql
--   npx wrangler d1 execute compound-core --env dev --remote --file=src/db/migrations/0018_device_tokens.sql
--
-- Unique key is (user_id, platform, token) — one row per device per user.
-- Same physical device on a different account is a different row.
-- Tokens rotate; we upsert on conflict and bump last_seen_at.

CREATE TABLE IF NOT EXISTS device_tokens (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  token         TEXT NOT NULL,
  app_version   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Primary read pattern: "find every active token for this user" (push fan-out).
CREATE INDEX IF NOT EXISTS idx_device_tokens_user
  ON device_tokens(user_id);

-- Uniqueness: same (user, platform, token) is always the same logical row.
-- A token rotation produces a new row; the old one gets pruned by the
-- nightly retention job (TODO: 0019_device_tokens_retention.sql) — for now
-- we just let stale rows accumulate. FCM/APNs return UNREGISTERED on send
-- and the dispatcher uses that signal to delete inline.
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_tokens_unique
  ON device_tokens(user_id, platform, token);
