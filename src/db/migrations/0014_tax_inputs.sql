-- Migration 0014: Manual tax-year inputs
-- Apply to: compound-core
-- Run: npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0014_tax_inputs.sql

-- Holds per-(user, tax_year) inputs that can't be derived from transactions:
--   filing_status         — drives standard-deduction comparison + medical floor base
--   agi_cents             — adjusted gross income; medical floor is 7.5% of this
--   mortgage_interest_*   — Box 1 of 1098 (most accurate source; bank-feed estimate ignored when present)
--   student_loan_*        — Box 1 of 1098-E
--   schedule_c_gross_*    — self-employed gross receipts (Schedule C line 1)
--   quarterly_paid_*      — total 1040-ES estimates paid for the year (sum of Q1-Q4)
--   charitable_extra_*    — manual additions beyond the auto-summed `charitable` category total (cash gifts not on bank feed, non-cash donations at FMV)
CREATE TABLE IF NOT EXISTS tax_inputs (
  user_id                          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  tax_year                         INTEGER NOT NULL,
  filing_status                    TEXT
                                     CHECK (filing_status IN ('single','mfj','mfs','hoh','qss')),
  agi_cents                        INTEGER,
  mortgage_interest_1098_cents     INTEGER,
  student_loan_interest_1098e_cents INTEGER,
  schedule_c_gross_cents           INTEGER,
  quarterly_paid_cents             INTEGER,
  charitable_extra_cents           INTEGER,
  notes                            TEXT,
  updated_at                       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, tax_year)
);
