-- Migration 0012 — let users override the detected billing frequency for
-- a recurring merchant.
-- Apply to: compound-core
--
-- Why: the detector assumes "appears in 3+ of last 6 months" = monthly,
-- which mis-reads quarterly / annual subscriptions (Costco membership,
-- domain renewals, anything billed every 3-12 months). When the override
-- is set, the subscriptions/forecast math divides the average charge by
-- frequency_months to get the true monthly cost equivalent.
--
-- Stored on recurring_overrides so it lives next to the exclude /
-- force_include flags and shares the same household scope.

ALTER TABLE recurring_overrides ADD COLUMN frequency_months INTEGER;
