-- Migration 0121 — member testimonials (growth plan WS-11).
-- Apply to: compound-core
--
-- Real social proof for the marketing homepage: members submit a short story
-- (/app/share-your-story — linked from the Win-of-the-Week email), the admin
-- reviews it (/admin/testimonials), and APPROVED rows render in the homepage
-- TestimonialsSection (still behind the NEXT_PUBLIC_SHOW_TESTIMONIALS master
-- flag; the section needs ≥3 approved quotes before it shows at all).
--
-- Consent = the form's required publication-consent checkbox (enforced by
-- testimonialSubmitSchema's z.literal(true) + audited on submit). ONE row per
-- user (UNIQUE): resubmission replaces a pending/rejected row and re-enters
-- review; an approved row is locked from the user side (see
-- lib/mutations/testimonials.ts). ON DELETE CASCADE: deleting the account
-- removes the quote — published social proof never outlives its author's
-- consent.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0121_testimonials.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0121_testimonials.sql

CREATE TABLE IF NOT EXISTS testimonials (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  quote         TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  context_label TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_testimonials_status
  ON testimonials(status, created_at DESC);
