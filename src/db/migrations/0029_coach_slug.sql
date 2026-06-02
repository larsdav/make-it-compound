-- Migration 0029: public-facing coach slug for /c/<slug> landing pages.
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0029_coach_slug.sql
--
-- Why: today clients have to (a) sign up, (b) navigate to settings, (c)
-- type a MIC-XXXXXX code. A coach-owned landing page at /c/<slug> with
-- photo + bio + booking URL converts a referral into a connected client
-- in one click. Slug is coach-chosen (validated kebab-case) and unique.

ALTER TABLE coach_profiles ADD COLUMN public_slug TEXT;

-- Partial unique index — only enforce uniqueness on non-NULL slugs so
-- coaches who haven't claimed one don't all collide on NULL.
CREATE UNIQUE INDEX IF NOT EXISTS coach_profiles_public_slug_unique
  ON coach_profiles (public_slug)
  WHERE public_slug IS NOT NULL;
