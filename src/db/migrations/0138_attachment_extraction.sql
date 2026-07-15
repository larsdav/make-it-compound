-- Apply to: compound-core
-- Receipt intelligence (2026-07-15): one Workers-AI vision pass per uploaded
-- receipt IMAGE stores its structured extraction here; split/category
-- suggestions and the total-verify line are DERIVED from it at read time
-- (lib/transactions/receipt-extract.ts), never stored.
--
-- extraction_status: pending | done | failed | skipped_opt_out | unsupported
--   (unsupported = PDFs and non-receipt images; NULL = pre-0138 row, treated
--   as "never attempted" and eligible for the manual re-extract route).
-- extraction_json: the zod-validated ReceiptExtraction payload (merchant,
--   date, totals, line items with category guesses). NULL until done.

ALTER TABLE transaction_attachments ADD COLUMN extraction_status TEXT;
ALTER TABLE transaction_attachments ADD COLUMN extraction_json TEXT;
