-- Migration 0034 — user-set expected charge amount + tolerance on
-- recurring_overrides.
-- Apply to: compound-core
--
-- Today the subscriptions/bills page computes `typicalCents` as the
-- average of observed charges. That's right most of the time, but
-- breaks in three known cases:
--   (a) Detector pulls a one-off purchase into the same group (jittered
--       merchant name) and the average drifts.
--   (b) Annual-billed sub with two charges 11 months apart — average is
--       fine, but the user wants to assert "$120 once a year, anything
--       else means something changed."
--   (c) Variable utility (water bill) the user wants to budget at a
--       fixed expected number even though actual charges fluctuate.
--
-- expected_amount_cents lets the user pin the value. amount_tolerance_pct
-- defines the ±band (default 15 at the lib layer when NULL). When the
-- next observed charge falls outside (expected × (1 ± tolerance/100)),
-- the bill is flagged `amountOutOfBand` and surfaced to the user — same
-- treatment as the existing priceChange badge, but driven by the user's
-- explicit expectation rather than the auto-detected median.
--
-- NULL on both columns = no override; detector uses computed typical.
-- Mutual-exclusion vs frequency_* is NOT required — a user can override
-- both cadence and amount on the same row.

ALTER TABLE recurring_overrides ADD COLUMN expected_amount_cents INTEGER;
ALTER TABLE recurring_overrides ADD COLUMN amount_tolerance_pct  INTEGER;
