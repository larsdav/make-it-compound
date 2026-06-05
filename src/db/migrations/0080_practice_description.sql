-- Apply to: compound-core
-- Replaces the credential gate (0079) with a practice description field.
-- "Financial coach" is an unregulated title — no credential is legally required.
-- Accountability comes from identity, the Coach Agreement, and admin review.
-- The admin_review_note and submitted_at columns from 0079 are kept as-is.

-- Drop the credential columns added in 0079.
-- D1 runs SQLite 3.44+ which supports DROP COLUMN.
ALTER TABLE coach_profiles DROP COLUMN credential_type;
ALTER TABLE coach_profiles DROP COLUMN credential_other_description;
ALTER TABLE coach_profiles DROP COLUMN credential_attestation;
ALTER TABLE coach_profiles DROP COLUMN credential_attested_at;
ALTER TABLE coach_profiles DROP COLUMN credential_attested_ip;
ALTER TABLE coach_profiles DROP COLUMN credential_attested_ua;

-- Add the practice description field.
ALTER TABLE coach_profiles ADD COLUMN practice_description TEXT;
-- Free-text answer to "How do you currently help people with money?"
-- Required for new applications (min 20 chars, enforced at app layer).
-- NULL for coaches approved before this migration.
