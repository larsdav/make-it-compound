-- Migration 0123 — expression index for case-insensitive profiles.email lookup.
-- Apply to: compound-core
--
-- resolveUserIdByEmail (app/api/webhooks/resend/route.ts) runs
--   SELECT id FROM profiles WHERE LOWER(email) = ? LIMIT 1
-- on every Resend contact.created / contact.updated webhook, to keep the
-- in-app newsletter / product-update toggles in lock-step with a hosted
-- unsubscribe. The only pre-existing index was idx_profiles_email (migration
-- 0073) — a PLAIN index on the raw `email` column. SQLite cannot use a plain
-- column index to satisfy a LOWER(email) = ? predicate (the indexed term has
-- to match the query expression), so every call fell back to a full table
-- scan of profiles, O(n) in the user base.
--
-- This adds a matching EXPRESSION index on LOWER(email) so the equality lookup
-- is index-backed. Email STORAGE casing is unchanged — email is still stored
-- verbatim (Supabase remains the source of truth); only the lookup path is
-- indexed. The older idx_profiles_email is kept: it still serves the raw-column
-- reads and is harmless.
--
-- Additive + idempotent (CREATE INDEX IF NOT EXISTS).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0123_profiles_email_lower_index.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0123_profiles_email_lower_index.sql

CREATE INDEX IF NOT EXISTS idx_profiles_email_lower
  ON profiles(LOWER(email));
