-- Migration 0058 — Web Push subscriptions (compound-notifs).
-- Apply to: compound-notifs
--
-- One row per browser/device push subscription. A user can have several
-- (laptop Chrome, phone Safari, installed PWA). Lives in compound-notifs
-- next to `notifications` because it's per-user, hot-write, and shares the
-- same growth + retention profile (dead endpoints get pruned, not archived).
--
-- The endpoint is the natural key (the push service mints a unique URL per
-- subscription); UNIQUE on it makes re-subscribe from the same browser an
-- idempotent UPSERT rather than a duplicate. p256dh + auth are the client's
-- ECDH public key + auth secret (base64url) used by RFC 8291 payload
-- encryption — see lib/push/web-push.ts.
--
-- failure_count + last_success_at drive pruning: a 404/410 from the push
-- service means the subscription is gone for good (browser uninstalled /
-- permission revoked) and we delete immediately; transient 5xx just bumps
-- the counter so a daily sweep can retire chronically-failing endpoints.
--
-- No pref column gates push: lib/notifications.notify() already applies the
-- user's in-app notification gate BEFORE it fans out to the consumer worker,
-- and only the consumer sends web push — so an in-app-muted category never
-- reaches the push path. OS/browser permission + (un)subscribe is the user's
-- other control surface.
--
-- Apply to BOTH compound-notifs and compound-notifs-dev:
--   npx wrangler d1 execute compound-notifs     --remote --file=src/db/migrations/0058_push_subscriptions.sql
--   npx wrangler d1 execute compound-notifs-dev --remote --file=src/db/migrations/0058_push_subscriptions.sql

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  endpoint        TEXT NOT NULL UNIQUE,        -- push service URL (the natural key)
  p256dh          TEXT NOT NULL,               -- client ECDH public key, base64url
  auth            TEXT NOT NULL,               -- client auth secret, base64url
  user_agent      TEXT,                        -- coarse device label for the UI
  failure_count   INTEGER NOT NULL DEFAULT 0,  -- consecutive non-410 send failures
  last_success_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- "all of this user's subscriptions" is the only multi-row query (fan-out on
-- notify + the settings list), so a single composite index covers it.
CREATE INDEX IF NOT EXISTS idx_push_subs_user
  ON push_subscriptions(user_id, created_at DESC);
