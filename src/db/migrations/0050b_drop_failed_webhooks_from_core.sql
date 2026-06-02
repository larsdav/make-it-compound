-- 0050b_drop_failed_webhooks_from_core.sql
-- Apply to: compound-core
--
-- Drop failed_webhooks from compound-core. Apply ONLY after:
--   1. 0050_failed_webhooks_to_audit.sql has been applied to compound-audit
--   2. Any historical rows have been backfilled (or table is empty)
--   3. Code is deployed reading/writing DB_AUDIT
--
-- Run against compound-core (prod + dev).

DROP INDEX IF EXISTS idx_failed_webhooks_notified;
DROP TABLE IF EXISTS failed_webhooks;
