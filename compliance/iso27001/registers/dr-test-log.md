# DR / Backup-Restore Test Log

**ISO 27001:2022 A.8.13 / A.5.30** | Owner: David Larsen | Started: 2026-07-01

Backup-restore is tested at least annually against the targets in
[13](../13-business-continuity-and-dr-plan.md): **RPO ≤ 24h, RTO ≤ 4h**.

| Test date | Scope | Method | RPO actual | RTO actual | Result | Notes |
|---|---|---|---|---|---|---|
| _pending — first test due by 2026-09-30 (CA-06 / R-08)_ | D1 point-in-time restore | `wrangler d1 time-travel` restore to scratch DB, verify row integrity | — | — | — | Also verify R2 cold-archive readback + Supabase PITR. |

**Test procedure:**
1. Pick a D1 DB; note a known recent row/state.
2. Restore a Time-Travel snapshot to a scratch database.
3. Verify integrity (row counts, a known record, audit-chain verify on
   compound-audit).
4. Measure elapsed time (RTO) and the snapshot lag (RPO).
5. Record here; raise a corrective action if targets missed.

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-07-01 | Initial issue; first test pending. |
