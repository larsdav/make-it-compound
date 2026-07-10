-- Apply to: compound-core
-- 0134: D1-backed atomic operational counters (perf audit 2026-07-10).
--
-- Replaces the racy KV get-then-put counters that back operational
-- tripwires/breakers: the global daily AI-call budget (`ai:calls:<date>`,
-- lib/ai/budget.ts) and the Cloudflare-email health counters
-- (`email_cf_sent:<month>` / `email_cf_failed:<day>`, queue-consumer).
-- KV caps sustained writes at ~1/sec per key and has no atomic increment,
-- so concurrent bumps (queue-consumer concurrency, inline sync
-- categorization) silently undercounted — weakening the very cost breakers
-- the counters feed. A single-statement UPSERT here is atomic under D1's
-- single-writer semantics, mirroring email_send_counters (lib/email.ts).
--
-- Keys are date-scoped strings (e.g. `ai:calls:2026-07-10`,
-- `email_cf_sent:2026-07`), so rows are naturally bounded; the daily
-- LOG_RETENTION sweep prunes rows whose updated_at is older than 60 days.
CREATE TABLE IF NOT EXISTS ops_counters (
  counter_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ops_counters_updated ON ops_counters(updated_at);
