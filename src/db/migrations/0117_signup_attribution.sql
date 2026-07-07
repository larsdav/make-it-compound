-- Migration 0117 — signup attribution (growth plan WS-1, docs/growth-plan.md).
-- Apply to: compound-core
--
-- One-shot, first-touch marketing attribution for each new account: UTM
-- params / ad click-id inference / external referrer host captured
-- client-side into the `mic_attrib` cookie on the visitor's first marketing
-- touch (components/marketing/AttributionCapture.tsx), plus the optional
-- self-reported "how did you hear about us" answer from the signup form
-- (HttpOnly `mic_signup_hdyhau` cookie, allowlisted values only).
--
-- Stamped ONCE by completePostAuth (lib/auth/post-login.ts) when
-- ensureUserBootstrap reports first profile creation — write-once by design
-- (INSERT OR IGNORE), never updated afterwards. A separate table rather than
-- profiles columns so the write-once data stays outside the profile-cache
-- invalidation contract.
--
-- No PII: hostnames + sanitized, length-capped tokens only (lib/attribution.ts)
-- — never full referrer URLs, emails, or IPs. Erasure rides the profiles
-- CASCADE (account deletion removes this row with the profile, same as the
-- other REFERENCES profiles(id) tables).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0117_signup_attribution.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0117_signup_attribution.sql

CREATE TABLE IF NOT EXISTS signup_attribution (
  user_id        TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  utm_source     TEXT,
  utm_medium     TEXT,
  utm_campaign   TEXT,
  referrer_host  TEXT,
  landing_path   TEXT,
  hdyhau         TEXT,
  first_touch_at TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
