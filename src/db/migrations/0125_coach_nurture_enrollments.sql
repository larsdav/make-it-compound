-- Migration 0125 — coach-nurture drip enrollments (coach-toolkit leads).
-- Apply to: compound-audit
--
-- One row per LEAD (not app user — leads have no profiles row, hence no
-- user_id) captured by the /coaches/toolkit landing page via POST
-- /api/subscribe with signup_source="coach-toolkit". Drives the 5-email
-- nurture sequence (outreach/templates/nurture-sequence.md; day 0/3/7/14/21)
-- sent by the consumer worker's daily coach-nurture cron
-- (src/workers/cron/coach-nurture.ts) through the EMAIL_QUEUE Resend path.
--
-- Lives in compound-audit next to the other email-pipeline state
-- (email_events, email_send_counters) — it is send bookkeeping, not
-- user-keyed product data.
--
-- Lifecycle (stamps, never deletes):
--   • enrolled_at      — set once at capture. Re-signup NEVER re-enrolls or
--                        resets the sequence (INSERT .. ON CONFLICT(email)
--                        DO NOTHING in lib/marketing/nurture.ts) — an
--                        unsubscribed or completed lead stays that way.
--   • last_step_sent   — 0 (none) … 5 (sequence finished). The cron advances
--                        it by exactly one per run when the next step is due.
--   • unsubscribed_at  — stamped by /unsubscribe?channel=coach_nurture
--                        (token = unsubscribe_token below); excludes the row
--                        from all future selection.
--   • completed_at     — stamped when step 5 is sent; terminal.
--
-- unsubscribe_token: 48-hex random (same format as profiles.unsubscribe_token
-- — the existing DB-token unsubscribe pattern, /unsubscribe TOKEN_REGEX).
-- Minted at enrollment on the MAIN worker; the cron reads it from the row so
-- the consumer worker never needs a signing secret to build the link.

CREATE TABLE IF NOT EXISTS coach_nurture_enrollments (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE,
  first_name        TEXT,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  enrolled_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_step_sent    INTEGER NOT NULL DEFAULT 0 CHECK (last_step_sent BETWEEN 0 AND 5),
  last_sent_at      TEXT,
  unsubscribed_at   TEXT,
  completed_at      TEXT
);

-- The daily cron scans active enrollments only (partial index keeps it tiny
-- as unsubscribed/completed rows accumulate).
CREATE INDEX IF NOT EXISTS idx_coach_nurture_active
  ON coach_nurture_enrollments (enrolled_at)
  WHERE unsubscribed_at IS NULL AND completed_at IS NULL;
