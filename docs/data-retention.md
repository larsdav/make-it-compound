# Data Retention Policy

This document defines how long each class of user data is kept, what triggers
its deletion, and the legal basis for retention.

Last updated: 2026-06-25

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
| **Audit log** | `audit_log` (D1 / compound-audit) | 90 days online, then archived to `audit_log_archive` | Hard-deleted after **7 years** | Nightly retention cron + anonymization on account deletion | Security / fraud prevention (legitimate interest) |
| **Webhook logs** | `webhook_events`, `failed_webhooks` (D1 / compound-audit) | 90 days for `status='processed'`, indefinite for `failed`/`dead_letter` (flagged for review) | Hard-deleted at 90 days for processed | Nightly retention cron | Debugging |
| **Notifications** | `notifications` (D1 / compound-notifs) | 180 days unread, 30 days dismissed | Hard-deleted by daily cron | Cron-driven retention | Operational only |
| **Vectorize embeddings** (transactions) | `compound-embeddings` index | Until transaction is deleted | Deleted on account deletion via `deleteTransactionEmbeddings` | Account deletion | Service operation |
| **Vectorize embeddings** (Sanity content) | `compound-embeddings` index | Until Sanity content is unpublished | Deleted on Sanity unpublish webhook | Content edit | Service operation |
| **R2 archives** (audit, exports) | `compound-files` bucket | 7 years (audit), 30 days (exports) | Hard-deleted by lifecycle | R2 lifecycle policy | Compliance |
| **Paddle customer + subscription** | Paddle (external MoR) | Until account deletion | Customer/subscription handled via Paddle API | Account deletion | Contractual |
| **Supabase auth user** | Supabase auth.users | Until account deletion | Hard-deleted last in the chain | Account deletion | Contractual |

---

## Deletion flow

User-initiated account deletion is a two-step process:

1. **Schedule deletion** (`scheduleDeletion(userId, email)`) — sets a 7-day grace window.
   Updates `profiles.deletion_scheduled_at` + sends confirmation email. User
   can cancel any time before the window expires.
2. **Hard delete** (`hardDeleteUser(userId)`) — runs daily via cron for users
   whose grace window has expired. The sequence:
   - Look up user from Supabase auth (idempotent — `user_not_found` is success)
   - Revoke all Plaid items (best-effort)
   - Delete Vectorize embeddings (best-effort)
   - Sign out all sessions globally
   - **Delete D1 rows explicitly** — `DELETE FROM profiles` (cascades all
     compound-core tables) + direct `DELETE FROM transactions`
     (compound-ledger) + `DELETE FROM session_notes` + `DELETE FROM
     client_invitations` (compound-sessions). `audit_log` is intentionally
     retained for compliance.
   - Delete the Supabase auth user (point of no return — idempotent on retry)
   - Send the final "your account is deleted" email

Audit log entries created BEFORE deletion remain in `audit_log_archive` for
the full 7 years. They are anonymized — `user_id` becomes NULL, `ip_address`
is stripped — so they retain operational value for fraud / pattern analysis
without identifying a deleted person.

---

## Active-account data minimization

- Only Plaid `transactions` product is requested at Link time — no `identity`,
  `investments`, or `liabilities`. This is enforced at `lib/plaid.ts`.
- IP addresses in `audit_log` are kept for 90 days online, then anonymized to
  `/24` (IPv4) or `/64` (IPv6) prefix in the archive, then hard-deleted at 7
  years total.
- User-agent strings are stored verbatim (low PII value, useful for fraud).

---

## Right to be forgotten — what we keep after deletion

Per GDPR Article 17 / CCPA 1798.105, a deleted user's row graph is removed
from active tables. The only data we retain is:

- **Anonymized audit log entries** — `user_id` set to NULL. We keep these
  for fraud / pattern analysis. No PII remains.
- **Aggregated financial statistics** that never identified the user
  (e.g. "monthly active users" counts).
- **Paddle invoices** — required by tax law in most jurisdictions. Paddle,
  as the Merchant of Record, retains these per their own policy regardless of
  customer-object deletion.

If a deleted user asks specifically for full erasure, contact
[ADMIN_EMAIL] to manually purge the corresponding `audit_log_archive`
rows.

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

- 2026-05-19 — Initial document. Includes the cross-DB explicit-DELETE fix
  for `hardDeleteUser` (the Supabase → D1 cascade gap caught in audit).
