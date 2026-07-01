# Business Continuity & Disaster Recovery Plan

**Document:** ISMS-13 | **ISO 27001:2022:** A.5.29, A.5.30, A.8.13, A.8.14
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually; DR restore test at least annually.

> Operational companion: [RUNBOOK.md](../../RUNBOOK.md) §7 (disaster recovery)
> and §1–§3 (provider outages, rollback).

---

## 1. Objectives

- **RPO ≤ 24 hours** (max acceptable data loss).
- **RTO ≤ 4 hours** (max acceptable time to restore a critical path).

## 2. Backups (A.8.13)

| Data | Mechanism | Window |
|---|---|---|
| D1 (all six DBs) | Cloudflare **Time Travel** point-in-time restore | 30 days |
| Cold archives (audit, transactions, webhook/email events) | R2 NDJSON archives (audit bucket object-locked) | Durable / retained |
| Auth identity | Supabase point-in-time recovery | Per plan |
| Config | Git (config-as-code) | Full history |

## 3. Redundancy (A.8.14)

Cloudflare's global edge + managed D1/R2 replication provide processing and
storage redundancy (inherited from the provider). Two-worker split (main +
consumer) isolates background failure from the request path.

## 4. Recovery procedures (A.5.30)

- **Provider outage (Plaid / Supabase):** surface status to users, gate with the
  maintenance KV flag if needed, reconcile on recovery — [RUNBOOK §1–§2](../../RUNBOOK.md).
- **Bad deploy:** roll back the Worker to the prior Cloudflare version; roll back
  a migration per [RUNBOOK §3](../../RUNBOOK.md).
- **Data loss/corruption:** restore the affected D1 DB via
  `wrangler d1 time-travel`; reconcile; for auth, Supabase PITR — [RUNBOOK §7](../../RUNBOOK.md).

## 5. Testing (A.5.30) — evidence

`⚠ GAP`: a full restore test has not yet been performed and logged. **Action:**
restore a D1 Time-Travel snapshot to a scratch database, verify integrity,
record RPO/RTO actuals in [registers/dr-test-log.md](registers/dr-test-log.md)
within 90 days (R-08 / R-14).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
