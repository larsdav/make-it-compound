-- Apply to: compound-core
-- Adds credential verification fields to coach_profiles and switches new
-- applications to manual admin review (application_status stays 'pending'
-- until an admin approves or rejects). Existing approved coaches are
-- grandfathered — credential_type NULL and credential_attestation 0 are
-- intentional for historical rows.

ALTER TABLE coach_profiles ADD COLUMN credential_type TEXT;
-- 'CFP' | 'AFC' | 'ChFC' | 'RICP' | 'FBS' | 'ramsey_elp' | 'other'
-- NULL for coaches approved before this migration.

ALTER TABLE coach_profiles ADD COLUMN credential_other_description TEXT;
-- Free-text description, only populated when credential_type = 'other'.
-- Max 200 chars enforced at the application layer.

ALTER TABLE coach_profiles ADD COLUMN credential_attestation INTEGER NOT NULL DEFAULT 0;
-- 1 = applicant checked "I attest this credential is current and valid".

ALTER TABLE coach_profiles ADD COLUMN credential_attested_at TEXT;
-- ISO-8601 UTC timestamp of attestation. NULL for pre-migration rows.

ALTER TABLE coach_profiles ADD COLUMN credential_attested_ip TEXT;
-- Request IP at the moment the attestation checkbox was checked (same request
-- as form submission). Mirrors the pattern of terms_accepted_ip on profiles.
-- NULL for pre-migration rows.

ALTER TABLE coach_profiles ADD COLUMN credential_attested_ua TEXT;
-- User-Agent (truncated to 512 chars) at attestation time.
-- NULL for pre-migration rows.

ALTER TABLE coach_profiles ADD COLUMN admin_review_note TEXT;
-- Optional note the admin writes when approving or rejecting. NULL until reviewed.

ALTER TABLE coach_profiles ADD COLUMN submitted_at TEXT;
-- When the application was submitted (distinct from created_at which is row
-- creation). Populated by submitCoachApplication. Used to sort and age-alert
-- the admin review queue.

CREATE INDEX IF NOT EXISTS idx_coach_profiles_pending_submitted
  ON coach_profiles(submitted_at)
  WHERE application_status = 'pending';
