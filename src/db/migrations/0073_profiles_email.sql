-- 0073: denormalize user email onto profiles (compound-core)
-- Apply to: compound-core
--
-- auth.users (incl. email) lives in Supabase, not D1, so a D1 row could only
-- ever be identified by its opaque UUID — there was no way to tell who is who
-- when inspecting profiles/transactions/etc. directly. Stash the email on the
-- row (same denormalization precedent as coach_profiles.email, migration 0048)
-- so D1 alone answers "which user is this".
--
-- Populated going forward in lib/auth/post-login.ts (on the INSERT for new
-- users + a backfill UPDATE on every login) and in the coach-application
-- upsert. Existing rows are backfilled in bulk by
-- scripts/backfill-profile-emails.mjs (reads Supabase admin listUsers).
--
-- Nullable: Supabase is still the source of truth; this is a convenience
-- mirror that may briefly lag (e.g. an email change in Supabase before the
-- user's next login). Not unique-constrained for the same reason.
-- (Comment updated 2026-07-08: originally "we never look users up by this
-- column" — the Resend bounce/complaint webhook now DOES resolve users by
-- LOWER(email), backed by the expression index in migration 0123; lag/dupes
-- are acceptable there because suppression is best-effort per address.)

ALTER TABLE profiles ADD COLUMN email TEXT;

CREATE INDEX IF NOT EXISTS idx_profiles_email ON profiles(email);
