-- Migration 0037: persist legal acceptance on profiles.
-- Apply to: compound-core
--
-- Captures when (and against which version of) a user accepted the Terms,
-- Privacy Policy, and — for coaches — the Coach Agreement. The columns are
-- the legally-durable record; the corresponding audit_log entry is the
-- tamper-evident chain that proves the row wasn't backdated.
--
-- All columns are nullable so existing rows aren't retro-affected. Acceptance
-- is recorded on:
--   - completeOnboarding (customer / consumer side) → terms + privacy
--   - submitCoachApplyForm (coach signup)           → terms + privacy + coach
--
-- Versions are short strings like "2026-05-26" so we can detect users on an
-- older version and re-prompt when terms change materially.

ALTER TABLE profiles ADD COLUMN terms_accepted_at           TEXT;
ALTER TABLE profiles ADD COLUMN terms_version               TEXT;
ALTER TABLE profiles ADD COLUMN privacy_accepted_at         TEXT;
ALTER TABLE profiles ADD COLUMN privacy_version             TEXT;
ALTER TABLE profiles ADD COLUMN coach_agreement_accepted_at TEXT;
ALTER TABLE profiles ADD COLUMN coach_agreement_version     TEXT;
