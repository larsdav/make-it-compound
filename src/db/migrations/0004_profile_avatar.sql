-- Migration 0004: Profile avatars
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0004_profile_avatar.sql

-- Stores the R2 object key for the user's avatar image (WebP, 256x256).
-- Versioned filenames (avatars/<userId>-<ts>.webp) mean each new upload
-- gets a new URL, so we get free cache busting at the browser + CDN layer.
-- No `avatar_url` column — the URL is always `/api/r2/<key>` so we don't
-- duplicate data that depends on the same source.
ALTER TABLE profiles ADD COLUMN avatar_r2_key TEXT;
