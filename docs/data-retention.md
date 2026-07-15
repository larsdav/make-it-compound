# Data Retention Policy

This document defines how long each class of user data is kept, what triggers
its deletion, and the legal basis for retention.

Last updated: 2026-07-01

---

## Per-data-type retention

| Class | Where it lives | Active retention | Post-deletion | Trigger | Legal basis |
|---|---|---|---|---|---|
| **Account PII** (email, name, household size, monthly income) | `profiles` (D1 / compound-core) | Until account deletion | Hard-deleted immediately | User requests deletion → 7-day grace window → `hardDeleteUser` | Contractual / legitimate interest |
| **Plaid access tokens** (encrypted) | `plaid_items.access_token_encrypted` | Until item disconnected or account deleted | Hard-deleted (cascades from profiles) + token revoked via Plaid `/item/remove` | Bank disconnect, subscription cancel, account deletion | Necessary to provide service |
| **Transaction history** | `transactions` (D1 / compound-ledger) | 24 months online, then archived to `transactions_archive` | Hard-deleted on account deletion (cross-DB, explicit DELETE) | Account deletion | Contractual |
| **Account balances** | `accounts.current_balance_cents` | Until disconnect or account deletion | Hard-deleted (FK cascade) | Account deletion | Contractual |
| **Budgets, goals, debts, categories** | D1 / compound-core | Until account deletion | Hard-deleted (FK cascade from profiles) | Account deletion | Contractual |
| **Session notes** (coach-private, encrypted) | `session_notes` (D1 / compound-sessions) | Until coach OR client deletes | Hard-deleted on account deletion of either party | Account deletion of coach or client | Coach professional record-keeping (HIPAA-adjacent) — encrypted at rest |
| **Audit log** | `audit_log` (D1 / compound-audit); cold copy in R2 (`archives/audit/YYYY/MM/*.ndjson.gz`) | 90 days online (`AUDIT_RETENTION_DAYS`), then moved to the R2 cold archive by the daily cron | **RETAINED, not erased or anonymized** — the hash-chained log is append-only and survives account deletion; there is currently no automated hard-delete of the R2 archive | Daily cron archives >90d rows to R2; deletion flow deliberately does NOT touch `audit_log` | Security / fraud prevention (legitimate interest); tamper-evident record |
| **Webhook logs** | `webhook_events`, `failed_webhooks` (D1 / compound-audit) | 90 days for `status='processed'`, indefinite for `failed`/`dead_letter` (flagged for review) | Hard-deleted at 90 days for processed | Nightly retention cron | Debugging |
| **Notifications** | `notifications` (D1 / compound-notifs) | 180 days unread, 30 days dismissed | Hard-deleted by daily cron | Cron-driven retention | Operational only |
| **Receipt attachments** (user-uploaded receipt/invoice images + PDFs, migration 0137) | `transaction_attachments` (D1 / compound-core) + bytes in the private bucket (`R2_PRIVATE`/`compound-private`, `receipts/<uploaderId>/<txnId>/…`); read ONLY via the auth-gated `GET /api/attachments/[id]` — never a public URL; images re-encoded to webp at upload (EXIF/GPS stripped) | Until the user removes one, the parent manual transaction is deleted (cascade purge), or account deletion | Hard-deleted: rows cascade off `profiles`; objects swept by the deletion flow's `receipts/<userId>/` prefix purge (lib/lifecycle/deletion.ts) | Per-attachment delete, manual-transaction delete, account deletion | Contractual (user-provided content) |
| **Vectorize embeddings** (transactions) | `compound-embeddings` index | Until transaction is deleted | Deleted on account deletion via `deleteTransactionEmbeddings` | Account deletion | Service operation |
| **Vectorize embeddings** (Sanity content) | `compound-content` index (split from `compound-embeddings` 2026-07-14 so the public search path queries an index with no user data; contains only published marketing content — no personal data) | Until Sanity content is unpublished | Deleted on Sanity unpublish webhook | Content edit | Service operation |
| **R2 archives** (audit, exports) | audit → object-locked bucket (`R2_AUDIT`, falls back to `R2`); exports → private bucket (`R2_PRIVATE`/`compound-private`; pre-2026-07-01 objects may still be in the legacy public `R2`/`compound-files` until the one-time migration completes) | Audit archive: **retained indefinitely** (durable tamper-evident record; no automated prune). Exports: 30 days from completion (or from the request time, for a row that never completed) | Audit archive is not lifecycle-pruned today. Exports: the download LINK expires after 7 days (`DOWNLOAD_TTL_DAYS`), but the R2 object + `data_exports` row persist until the daily `purgeExpiredDataExports` sweep ([lib/lifecycle/export-purge.ts](../lib/lifecycle/export-purge.ts)) hard-deletes both at the 30-day mark (object first, then the row, so a partial failure retries cleanly) | Audit: none (indefinite retention). Exports: daily cron age cutoff, `EXPORT_RETENTION_DAYS=30` | Compliance / security | 
| **Edge request + security-event logs** (Cloudflare Logpush, 2026-07-14) | R2 `compound-logs` (`http_requests/{DATE}/`, `firewall_events/{DATE}/`, gzipped NDJSON) | **90 days** (bucket lifecycle rule `expire-logs-90d` auto-deletes) | Not tied to account deletion — infrastructure logs keyed by IP/Ray ID, not user id; they age out on the lifecycle rule | R2 object lifecycle | Security / fraud prevention (legitimate interest). Contains client IPs + user agents; PII fields (cookies, auth headers, request bodies) are deliberately NOT in the field list |
| **Paddle customer + subscription** | Paddle (external MoR) | Until account deletion | Customer/subscription handled via Paddle API | Account deletion | Contractual |
| **Supabase auth user** | Supabase auth.users | Until account deletion | Hard-deleted last in the chain | Account deletion | Contractual |

---

## Deletion flow

User-initiated account deletion is a two-step process:

1. **Schedule deletion** (`scheduleDeletion(userId, email)`) — sets a 7-day grace window.
   Updates `profiles.deletion_scheduled_at` + sends confirmation email. User
   can cancel any time before the window expires.
2. **Hard delete** — runs as the `AccountDeletionWorkflow`
   (`src/workers/workflows/account-deletion.ts`), triggered daily by cron for
   users whose grace window has expired. The step order (authoritative — this
   is the actual workflow sequence):
   1. Look up user from Supabase auth (idempotent — `user_not_found` is success)
   2. Revoke all Plaid access tokens via `/item/remove` (best-effort)
   3. Cancel billing (Paddle subscription) — MUST run before the D1 wipe
   4. Delete AI/Vectorize embeddings (best-effort)
   5. Revoke all sessions globally (Supabase `signOut(uid, "global")`)
   6. Delete R2 objects the user owns (avatars, exports)
   7. **Delete D1 rows explicitly** — `DELETE FROM profiles` (cascades all
      compound-core tables) + direct `DELETE FROM transactions`
      (compound-ledger) + `DELETE FROM session_notes` + `DELETE FROM
      client_invitations` (compound-sessions). `audit_log` is intentionally
      **retained** (see below).
   8. Remove the marketing contact (Resend)
   9. Delete the Supabase auth user (point of no return — idempotent on retry)
   10. Send the final "your account is deleted" email

The `audit_log` chain is **retained, not anonymized**. It is append-only and
hash-chained (deleting or editing interior rows is itself a tamper signal —
see [../specs/security.md](../specs/security.md)), so the deletion flow never
touches it. Rows created before a deletion stay intact in D1 (and in the R2
cold archive once >90 days old); they retain operational value for
fraud/pattern analysis. The deletion event itself is audited.

---

## Active-account data minimization

- Only Plaid `transactions` product is requested at Link time — no `identity`,
  `investments`, or `liabilities`. This is enforced at `lib/plaid.ts`.
- IP addresses and user-agent strings in `audit_log` are stored verbatim
  (useful for fraud/anomaly analysis) and are carried into the R2 cold archive
  after 90 days. There is currently no automated IP-truncation or hard-delete
  of archived audit rows — the tamper-evident chain is retained. (A future
  privacy-hardening step could truncate IPs in the archive; it is not
  implemented today, so this doc does not claim it.)

---

## Right to be forgotten — what we keep after deletion

Per GDPR Article 17 / CCPA 1798.105, a deleted user's row graph is removed
from active tables. The only data we retain is:

- **Audit log entries** (`audit_log`, D1 + R2 cold archive) — retained
  **intact and un-anonymized**. The log is append-only and hash-chained, so
  editing or deleting interior rows is itself a tamper signal (see
  [../specs/security.md](../specs/security.md)); it is kept as a
  tamper-evident security/fraud record. The deletion of the account is itself
  an audited event. This is the deliberate exception to the "row graph
  removed" rule above and the legal basis is legitimate interest in security
  and fraud prevention.
- **Aggregated financial statistics** that never identified the user
  (e.g. "monthly active users" counts).
- **Paddle invoices** — required by tax law in most jurisdictions. Paddle,
  as the Merchant of Record, retains these per their own policy regardless of
  customer-object deletion.

A legally-compelled erasure of specific `audit_log` rows (e.g. a valid GDPR
Art. 17 order that overrides the retention basis) is handled as a reviewed
change, never an ad-hoc `DELETE`: the resulting hash-chain break is registered
in [../lib/audit-known-breaks.ts](../lib/audit-known-breaks.ts) so the
tamper-evidence remains meaningful. Contact [ADMIN_EMAIL] to initiate that
process.

---

## Right to data portability

Users can request a JSON or CSV export of their data via
`/app/settings/data-export`. The export covers every owned row across all
six D1 databases plus their decrypted Plaid account masks and decrypted
session notes (coach-only). Generated asynchronously by `processNextExport`
in `lib/lifecycle/data-export.ts`.

---

## Backup retention

- D1: point-in-time restore for 30 days (Cloudflare Pro default — no setup).
- R2: object versioning is OFF by default. Lifecycle policies hard-delete on
  schedule; nothing is recoverable past the policy.
- Sanity content: Sanity's own version history, retained per their policy.

---

## Changelog

- 2026-07-14 — Added edge request/security-event logging: two Cloudflare
  Logpush jobs (zone `http_requests` + `firewall_events`) now push to the
  private R2 bucket `compound-logs`, 90-day lifecycle auto-delete. New
  retention row above; ISO policy 14 §3 updated in the same change.

- 2026-07-10 — GDPR exports now actually get purged: added
  `purgeExpiredDataExports` ([lib/lifecycle/export-purge.ts](../lib/lifecycle/export-purge.ts)),
  wired into the daily cron, which hard-deletes a `data_exports` row + its R2
  object 30 days after completion (or the request time, if the row never
  completed). Corrected the R2-archives row above, which previously claimed
  "export objects are cleaned up after download" — that was never true; the
  only existing time-based behavior was the 7-day download-LINK expiry
  (`DOWNLOAD_TTL_DAYS`), and nothing removed the object or row before this
  sweep shipped. Also corrected the bucket target from the public
  `compound-files` to the private `compound-private` bucket, matching the
  2026-07-01 R2 segregation.
- 2026-07-01 — Reconciled the audit-log model to the actual code: there is no
  `audit_log_archive` D1 table, no 7-year hard-delete, and no anonymization on
  deletion. `audit_log` archives to R2 NDJSON at 90 days (`AUDIT_RETENTION_DAYS`)
  and is RETAINED intact (append-only, hash-chained). Corrected the deletion
  step order to match `AccountDeletionWorkflow`.
- 2026-05-19 — Initial document. Includes the cross-DB explicit-DELETE fix
  for `hardDeleteUser` (the Supabase → D1 cascade gap caught in audit).
