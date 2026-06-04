-- Migration 0071: strengthen the legal-acceptance record with the accepting
-- user-agent and the content hash of the document version that was accepted.
-- Apply to: compound-core
--
-- Two additions, both permanent acceptance evidence (mirrored onto profiles
-- because audit_log purges after 90 days):
--
--   *_accepted_ua   — the User-Agent string of the request that accepted.
--                     Corroborates who/what device assented (alongside the IP
--                     added in migration 0068).
--   *_content_hash  — SHA-256 of the exact document source the user accepted
--                     (from lib/legal/content.ts). The version string says
--                     WHICH document; the hash pins WHAT IT SAID, so we can
--                     reproduce the precise text later (check out the git
--                     commit whose legal page hashes to this value).
--
-- All columns nullable so existing rows aren't retro-affected. Written
-- alongside the matching _accepted_at column by:
--   - acceptOnboardingTerms (web onboarding, step 0)    → terms + privacy
--   - completeOnboarding     (web, completion stamp)     → terms + privacy
--   - POST /api/onboarding/complete (mobile onboarding)  → terms + privacy
--   - submitCoachApplication (coach signup)              → terms + privacy + coach

ALTER TABLE profiles ADD COLUMN terms_accepted_ua            TEXT;
ALTER TABLE profiles ADD COLUMN terms_content_hash           TEXT;
ALTER TABLE profiles ADD COLUMN privacy_accepted_ua          TEXT;
ALTER TABLE profiles ADD COLUMN privacy_content_hash         TEXT;
ALTER TABLE profiles ADD COLUMN coach_agreement_accepted_ua  TEXT;
ALTER TABLE profiles ADD COLUMN coach_agreement_content_hash TEXT;
