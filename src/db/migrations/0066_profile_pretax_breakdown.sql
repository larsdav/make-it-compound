-- Migration 0066 — pre-tax paycheck breakdown (compound-core).
-- Apply to: compound-core
--
-- NOTE ON NUMBERING: this supersedes an earlier single-column attempt that was
-- applied to PROD out-of-band on 2026-06-02 under the filename
-- `0065_profile_pretax_contributions.sql` (added `monthly_pretax_contributions_cents`).
-- That number is burned in prod's schema_migrations ledger, so this migration
-- takes 0066 to apply cleanly to BOTH envs. The legacy single column is left in
-- prod (nullable, unread by any deployed code) — see project-state memory.
--
-- WHY: the FI engine ([[lib/freedom]]) and the savings rate ([[lib/savings-rate]])
-- key off NET take-home — money measured from deposits that land in the bank
-- ([[lib/income]]). Money deferred BEFORE the paycheck lands (401(k)/403(b),
-- employer match, HSA via payroll) is invisible, so the savings rate reads too
-- low and Years-to-FI too late. These columns let the user (or, later, Plaid
-- detection) declare the pre-paycheck buckets so they fold back into BOTH the
-- savings rate and the FI contribution. Taxes drop out of the FIRE-standard
-- rate, so we only need the SAVINGS buckets — never tax withholding.
--
-- Components (all monthly cents, NULL = not provided → engine behaves as before):
--   pretax_401k_cents   — employee 401(k)/403(b)/TSP elective deferral
--   pretax_match_cents  — employer match / contribution (the "free money")
--   pretax_hsa_cents    — HSA contributions made via payroll (employee+employer)
--   gross_income_cents  — optional true monthly gross (from a paystub); powers
--                         the "% of gross" framing. NOT required for the rate.
--   pretax_source       — 'manual' (user entered) | 'detected' (Plaid-suggested,
--                         user-confirmed). NULL = unset.
--
-- Apply to BOTH compound-core and compound-core-dev:
--   npx wrangler d1 execute compound-core     --remote --file=src/db/migrations/0066_profile_pretax_breakdown.sql
--   npx wrangler d1 execute compound-core-dev --remote --file=src/db/migrations/0066_profile_pretax_breakdown.sql

ALTER TABLE profiles ADD COLUMN pretax_401k_cents  INTEGER;
ALTER TABLE profiles ADD COLUMN pretax_match_cents INTEGER;
ALTER TABLE profiles ADD COLUMN pretax_hsa_cents   INTEGER;
ALTER TABLE profiles ADD COLUMN gross_income_cents INTEGER;
ALTER TABLE profiles ADD COLUMN pretax_source      TEXT;
