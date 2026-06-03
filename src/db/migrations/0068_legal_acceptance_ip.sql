-- Migration 0068: persist the IP address of each legal acceptance on profiles.
-- Apply to: compound-core
--
-- The audit_log already records the acceptance IP (its ip_address column plus
-- the metadata blob), but audit_log runs a 90-day hot window — rows older than
-- 90 days are archived to R2 and DELETED from D1. The profiles row is the
-- permanent, always-queryable acceptance proof (terms/privacy/coach
-- _accepted_at + _version), so we mirror the acceptance IP here too. That keeps
-- the IP evidence available as live, queryable data for the full retention life
-- of the account, not just the 90-day audit window.
--
-- All columns are nullable so existing rows aren't retro-affected. Written
-- alongside the matching _accepted_at column by:
--   - acceptOnboardingTerms (web onboarding, step 0)       → terms + privacy
--   - POST /api/onboarding/complete (mobile onboarding)    → terms + privacy
--   - submitCoachApplication (coach signup)                → terms + privacy + coach

ALTER TABLE profiles ADD COLUMN terms_accepted_ip           TEXT;
ALTER TABLE profiles ADD COLUMN privacy_accepted_ip         TEXT;
ALTER TABLE profiles ADD COLUMN coach_agreement_accepted_ip TEXT;
