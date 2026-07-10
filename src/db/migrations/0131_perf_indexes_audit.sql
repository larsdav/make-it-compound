-- Apply to: compound-audit
-- 0131: missing hot-path index on email_events (perf audit 2026-07-10).
--
-- The nightly email_events retention sweep (src/workers/cron/daily.ts, the
-- unnamed archival function preceding archiveOldCoachAccessLog) runs:
--
--   SELECT id, resend_id, event_type, recipient, subject, payload,
--          occurred_at, received_at
--     FROM email_events
--    WHERE (event_type IN ('email.bounced','email.complained') AND received_at < ?)
--       OR (event_type NOT IN ('email.bounced','email.complained') AND received_at < ?)
--    ORDER BY received_at ASC
--    LIMIT 1000
--
-- The event_type IN/NOT IN pair is exhaustive (every row matches one branch
-- or the other), so this reduces to a plain received_at range scan + sort —
-- but both existing indexes (idx_email_events_recipient, idx_email_events_type)
-- lead with recipient/event_type and trail with occurred_at, not received_at.
-- Neither can serve this query, so it full-scans + sorts the entire table
-- every night. Cost grows with the very backlog this job exists to shrink
-- (it runs in a 1000-row-per-iteration loop until caught up).
--
-- Additive + idempotent (CREATE INDEX IF NOT EXISTS).

CREATE INDEX IF NOT EXISTS idx_email_events_received
  ON email_events(received_at);
