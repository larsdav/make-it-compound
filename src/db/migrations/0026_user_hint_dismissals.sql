-- Migration 0026 — user_hint_dismissals for proactive in-app hints.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0026_user_hint_dismissals.sql
--      npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0026_user_hint_dismissals.sql
--
-- Backs the <ProactiveHint> component (components/app/ProactiveHint.tsx).
-- A hint is a short, one-time tooltip-style card that appears at a
-- teachable moment — first time safe-to-spend goes negative, first time
-- a price-hike is detected, first appearance of the ✨ Check category
-- badge, etc. Dismissed permanently per (user, hint_key).
--
-- Why a separate table vs a JSON column on profiles:
--   - Cheaper to extend — adding a 10th hint is no schema change
--   - Each row is independently queryable (admin: "how many users
--     dismissed price-hike-warning?")
--   - JSON-in-D1 reads OK but writes require read-modify-write under
--     concurrent dismiss requests, which is exactly what a Sentry-prone
--     "user clicks 'Got it' twice fast" looks like
--
-- Hint keys are lowercase-dotted slugs (e.g. "dashboard.safe_to_spend_negative")
-- so the namespace is obvious in queries and analytics.

CREATE TABLE IF NOT EXISTS user_hint_dismissals (
  user_id      TEXT NOT NULL,
  hint_key     TEXT NOT NULL,
  dismissed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, hint_key)
);

-- Lookup pattern is always "give me every dismissed key for this user".
-- The PRIMARY KEY's leading user_id makes that a covered scan — no extra
-- index needed.
