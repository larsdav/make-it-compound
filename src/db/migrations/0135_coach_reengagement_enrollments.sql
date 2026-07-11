-- Migration 0135 — coach re-engagement drip enrollments (applied-but-no-plan coaches).
-- Apply to: compound-audit
--
-- One row per coach APPLICANT (marketing-plan Track A2): a coach who submits
-- /coaches/apply is enrolled here by submitCoachApplication
-- (lib/coach/applications.ts → lib/marketing/reengagement.ts, best-effort),
-- and the consumer worker's daily coach-reengagement cron
-- (src/workers/cron/coach-reengagement.ts) sends the 3-email sequence
-- (day 3/10/21 after application — copy in
-- outreach/templates/reengagement-sequence.md) through the EMAIL_QUEUE
-- Resend path — IF the coach still hasn't picked a paid plan at each send
-- time (no coach_subscriptions row; checked against compound-core at send).
--
-- Deliberately the SAME shape as coach_nurture_enrollments (0125) plus a
-- user_id column: unlike toolkit leads, applicants DO have a profiles row
-- (submitCoachApplication creates the account), and the cron needs the id
-- for its compound-core skip checks (subscription / application_status /
-- deletion). Lives in compound-audit next to the rest of the email-pipeline
-- state — it is send bookkeeping, not user-keyed product data.
--
-- Lifecycle (stamps, never deletes):
--   • enrolled_at      — set once at application submit. Re-application NEVER
--                        re-enrolls or resets the sequence (INSERT .. ON
--                        CONFLICT(email) DO NOTHING in lib/marketing/
--                        reengagement.ts).
--   • last_step_sent   — 0 (none) … 3 (sequence finished). The cron advances
--                        it by exactly one per run when the next step is due.
--   • unsubscribed_at  — stamped by /unsubscribe?channel=coach_reengagement
--                        (token = unsubscribe_token below), or by the cron
--                        when the coach's product_updates preference is off;
--                        permanent — excludes the row from all future
--                        selection.
--   • completed_at     — stamped when step 3 is sent, OR by the cron as a
--                        terminal skip (coach picked a plan / application
--                        rejected / account deletion scheduled / profile
--                        gone). Terminal either way.
--
-- unsubscribe_token: 48-hex random (same format as profiles.unsubscribe_token
-- and coach_nurture_enrollments — /unsubscribe TOKEN_REGEX). Minted at
-- enrollment on the MAIN worker; the cron reads it from the row so the
-- consumer worker never needs a signing secret to build the link.

CREATE TABLE IF NOT EXISTS coach_reengagement_enrollments (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  email             TEXT NOT NULL UNIQUE,
  first_name        TEXT,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  enrolled_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_step_sent    INTEGER NOT NULL DEFAULT 0 CHECK (last_step_sent BETWEEN 0 AND 3),
  last_sent_at      TEXT,
  unsubscribed_at   TEXT,
  completed_at      TEXT
);

-- The daily cron scans active enrollments only (partial index keeps it tiny
-- as unsubscribed/completed rows accumulate).
CREATE INDEX IF NOT EXISTS idx_coach_reengagement_active
  ON coach_reengagement_enrollments (enrolled_at)
  WHERE unsubscribed_at IS NULL AND completed_at IS NULL;
