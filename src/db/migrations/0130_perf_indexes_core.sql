-- Apply to: compound-core
-- 0130: missing hot-path indexes on compound-core (perf audit 2026-07-10).
--
-- Four queries currently full-scan a table because no existing index leads
-- with the column(s) they filter/sort on:
--
--  1. coach_access_log — the nightly archival sweep
--     (src/workers/cron/daily.ts archiveOldCoachAccessLog) runs
--       WHERE created_at < ? ORDER BY created_at ASC LIMIT 1000
--     but both existing indexes (idx_coach_access_coach, idx_coach_access_customer)
--     lead with coach_id/customer_id — created_at is only a trailing sort
--     column under those, unusable for a bare created_at range+order. This is
--     an append-only, write-heavy table (~5 reads/client/day at scale), so
--     the sweep that's supposed to shrink it instead full-scans it every night.
--
--  2. sponsored_seats — middleware.ts's app-gate cache-miss path and
--     lib/billing/entitlement.ts's gateForApp both do a "latest row for this
--     client" read:
--       SELECT status, ended_at FROM sponsored_seats
--       WHERE client_user_id = ? ORDER BY started_at DESC LIMIT 1
--     (entitlement.ts currently orders by created_at — a parallel change is
--     aligning it to started_at DESC to match middleware.ts). The only two
--     existing indexes are partial on status='active'
--     (idx_sponsored_seats_client_active, idx_sponsored_seats_coach_active),
--     which can't serve a query that has to see revoked/lapsed rows too (the
--     grace-period check needs the most recent row regardless of status).
--
--  3. coach_invoices — the daily recurring-invoice generator
--     (lib/coach/payments-recurring.ts generateDueInvoices) joins + groups
--     across ALL coaches' open recurring series:
--       FROM coach_invoices i JOIN coach_services s ON s.id = i.service_id
--       WHERE s.kind='recurring' AND s.archived_at IS NULL
--         AND i.service_id IS NOT NULL AND i.issued_at IS NOT NULL
--       GROUP BY i.coach_id, i.client_user_id, i.service_id
--     coach_invoices has no index at all on service_id — every qualifying
--     service forces a full scan of coach_invoices to find its invoices.
--     Partial on service_id IS NOT NULL since draft invoices (service_id can
--     be NULL for ad-hoc one-offs) are irrelevant to this query and to the
--     UNIQUE payment-ref index's neighbors.
--
--  4. plaid_items — the dormant-connection sweep
--     (src/workers/cron/dormant-accounts.ts runDormantAccountSweep) runs
--       WHERE pi.status = 'needs_reauth' AND pi.requires_reauth_at IS NOT NULL
--         AND pi.requires_reauth_at < ? ORDER BY pi.requires_reauth_at ASC
--     The existing idx_plaid_items_needs_reauth is partial on status but
--     keyed on user_id (a "find this user's broken items" index) — no index
--     supports "list ALL needs_reauth items sorted by how overdue they are."
--
-- All additive + idempotent (CREATE INDEX IF NOT EXISTS); no existing index
-- is touched.

CREATE INDEX IF NOT EXISTS idx_coach_access_log_created
  ON coach_access_log(created_at);

CREATE INDEX IF NOT EXISTS idx_sponsored_seats_client_history
  ON sponsored_seats(client_user_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_coach_invoices_service
  ON coach_invoices(service_id, issued_at)
  WHERE service_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_plaid_items_needs_reauth_at
  ON plaid_items(requires_reauth_at)
  WHERE status = 'needs_reauth';

--  5. transaction_links — the SOLO branch of loadLinksForScope
--     (lib/transaction-links.ts, run on every Plaid sync for every
--     non-household user) reads
--       WHERE active = 1 AND user_id = ?
--     All three existing indexes are built on the EXPRESSION
--     COALESCE(household_id, user_id), which a bare user_id predicate can't
--     use — and the query itself can't be rewritten to the COALESCE form
--     because a departed household member's rows keep a stale non-NULL
--     household_id (see loadLinksForScope's doc comment). A plain partial
--     index serves the query as written.
CREATE INDEX IF NOT EXISTS idx_txn_links_user_active
  ON transaction_links(user_id)
  WHERE active = 1;
