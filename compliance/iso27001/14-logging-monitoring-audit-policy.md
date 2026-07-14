# Logging, Monitoring & Audit Policy

**Document:** ISMS-14 | **ISO 27001:2022:** A.8.15, A.8.16 (+ 5.28, 5.33)
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually.

---

## 1. Audit logging (A.8.15, A.5.33)

- Every sensitive event writes to **`audit_log`** (compound-audit): login/logout,
  failed logins, financial-data reads/writes, Plaid connect/disconnect, account
  deletion, settings changes, billing, coach access, legal acceptance, anomaly
  detections.
- Schema: `id, user_id, action, resource_type, resource_id, ip_address,
  user_agent, timestamp, success` (+ target_user_id, metadata).
- **Tamper-evident:** the log is **hash-chained** (migration 0006) and
  **append-only**. Deleting or editing an interior row breaks the chain and
  fires the daily integrity cron as a **SEV-1 tamper signal**. It is never
  "fixed" by recomputing hashes (that launders evidence).

## 2. Integrity verification & external anchoring

- The **daily `audit-integrity` cron**
  ([src/workers/cron/audit-integrity.ts](../../src/workers/cron/audit-integrity.ts))
  re-verifies the chain and emails `ADMIN_ALERT_EMAIL` on any break.
- **External anchoring** defends against a whole-table rewrite: each day the
  current chain head `row_hash` is pinned to R2 as a self-chained anchor
  (`audit-anchors/<date>.json`, `lib/audit.ts` `writeAuditAnchor`), and
  `verifyAuditAnchors` re-checks that recently-anchored heads still resolve to a
  live row — a rewrite makes a pinned head disappear (`head_missing`). The
  anchor bucket is object-locked + least-privilege.

## 3. Retention (A.8.15)

- `audit_log` rows stay hot in D1 for **90 days** (`AUDIT_RETENTION_DAYS`), then
  the daily cron moves them to the R2 cold archive
  (`archives/audit/YYYY/MM/*.ndjson.gz`, object-locked bucket when bound).
- The log is **retained across account deletion** (legitimate interest, security
  /fraud) and is **not** anonymized — see
  [../../docs/data-retention.md](../../docs/data-retention.md). A
  legally-compelled erasure is a reviewed change registered in
  [../../lib/audit-known-breaks.ts](../../lib/audit-known-breaks.ts).
- `webhook_events` in `failed`/`dead_letter`/`received` status are never
  auto-deleted (kept for review).
- **Edge logs (Cloudflare Logpush, 2026-07-14):** two zone Logpush jobs push
  `http_requests` and `firewall_events` (WAF/rate-limit/bot mitigations) to the
  private R2 bucket `compound-logs` in daily folders, retained **90 days** via
  a bucket lifecycle rule. Field selection excludes cookies, auth headers, and
  bodies (client IP + UA are included — security legitimate interest; see
  [../../docs/data-retention.md](../../docs/data-retention.md)). These provide
  the independent request-level forensic trail the D1 `audit_log` (action-level)
  does not cover.

## 4. Application logging & scrubbing (A.8.11)

- Structured logging via [lib/log.ts](../../lib/log.ts), which **scrubs
  sensitive fields** automatically. No `console.log` in production code.
- Decrypted values (Plaid tokens, masks, notes) are never logged.

## 5. Monitoring (A.8.16)

| Signal | Source | Alert |
|---|---|---|
| Anomalies (failed-login bursts, mass reads, webhook-sig failures, cross-user access) | `lib/anomaly` | Email `ADMIN_ALERT_EMAIL` |
| Audit-chain break | daily cron | Email (SEV-1) |
| Errors / spikes | Sentry (server + worker) | Sentry alerts |
| Availability | Better Stack uptime + status page | On-call/email |
| Cost/abuse (Plaid, AVM, per-household) | cost-alert crons | Email |
| DB size / shard-needed | daily cron | KV flag + email |

## 6. Clock & time (A.8.17)

All timestamps are UTC ISO-8601; time comes from the managed Cloudflare/Supabase
platforms.

## 7. Monitoring the logs themselves

Anomaly alerts and the audit-integrity result are reviewed as they arrive;
`/admin` surfaces orphaned-items and other operational flags. Log/monitor
review cadence is folded into incident detection ([SECURITY.md §4.1](../../SECURITY.md)).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
