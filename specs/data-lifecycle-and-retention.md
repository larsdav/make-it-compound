# Data Lifecycle & Retention

## Purpose

How data is born, archived, and erased. Three tables grow unbounded
(`transactions`, `audit_log`, `webhook_events`) and are kept inside D1's 10 GB
per-database ceiling via R2 archival (not partitioning — D1 has none). Account
deletion fully erases a user; bank disconnection erases that bank's data.

## Invariants

- **Account deletion is a complete erase, in order.** The authoritative
  sequence is the `AccountDeletionWorkflow`
  ([src/workers/workflows/account-deletion.ts](../src/workers/workflows/account-deletion.ts)),
  whose durable steps run in exactly this order:
  (1) `lookup-user` (Supabase auth; `user_not_found` is idempotent success),
  (2) `revoke-plaid-tokens` (all Plaid access tokens via `/item/remove`),
  (3) `cancel-billing` (**cancel any live processor subscription IMMEDIATELY**
  via `cancelBillingForUser` → `provider.cancelImmediately` — MUST precede the
  D1 wipe, see next bullet),
  (4) `delete-ai-embeddings` (Vectorize, best-effort),
  (5) `revoke-sessions` (Supabase global sign-out),
  (6) `delete-r2-objects` (avatars/exports — BEFORE the D1 cascade so the keys
  are still readable off `profiles`/`coach_profiles`),
  (7) `delete-d1-data` (all transactions/accounts/financial data + the profile
  cascade; `audit_log` deliberately RETAINED),
  (8) `remove-marketing-contact` (Resend),
  (9) `delete-supabase-auth` (point of no return — idempotent on retry),
  (10) `send-confirmation-email`.
  Sessions are revoked at step 5 (not first): the workflow's durable retries
  make ordering safe, and killing billing + Plaid before touching data is the
  load-bearing part.
- **Billing cancellation MUST precede the D1 wipe.** The `cancel-billing` step
  (step 3 above) cancels the consumer (`subscriptions.user_id`) AND coach
  (`coach_subscriptions.coach_id`) subscription at the processor BEFORE
  `delete-d1-data` (step 7) deletes the row holding `billing_subscription_ref`. Omitting it is what let a deleted account keep
  getting charged — re-signing up then created a SECOND live subscription and a
  double bill (2026-06-17 incident). `cancelImmediately` is idempotent
  (already-cancelled / 404 → no-op); a genuine processor failure throws so the
  durable workflow step retries instead of wiping the ref while billing
  continues. If billing is entirely unconfigured (pre-launch) yet a ref exists,
  the step logs `cancel_billing_provider_unconfigured` and skips rather than
  bricking deletion.
- **The grace-period drain is cron-driven.** `/api/account/delete` only stamps
  `deletion_scheduled_at` (7-day grace). The hard delete is dispatched by the
  consumer's **hourly (`0 * * * *`) cron**, which POSTs the main worker's
  `/api/jobs/hard-delete` via the `MAIN_APP` service binding (same pattern as
  reconcile); that route runs `findDueDeletions` and creates one
  `AccountDeletionWorkflow` per due user. The route depends on Next.js context
  (`getEnvAsync` + `WORKFLOW_ACCOUNT_DELETION.create`), so it CANNOT run directly
  inside the consumer's scheduled handler — it must go through the service
  binding. If this cron call is missing, scheduled users are stamped but never
  erased (the 2026-06-12 dev gap: route + workflow existed, nothing invoked them).
- **`audit_log` is RETAINED across account deletion — never erased per-user.** The
  product flow (`deleteUserD1Rows`) deliberately does NOT touch `audit_log`
  (compound-audit); the tamper-evident hash chain (specs/security.md) makes
  interior deletes destructive, and security/audit logs are kept under the
  legal-obligation / legitimate-interest basis, not subject to erasure. **Never run
  `DELETE FROM audit_log` by hand to scrub a user** — it breaks the chain on every
  descendant row and trips the daily integrity cron (this is exactly what the
  2026-06-04 GDPR-purge incident did; see SECURITY.md §4). You also can't
  "anonymize" rows in place: `user_id` is part of the hashed payload, so nulling it
  is itself a rule-1 break. If a regulator ever compels erasing audit PII for a
  specific user, the ONLY sanctioned path is: delete via a reviewed change, then
  register each resulting orphan in `lib/audit-known-breaks.ts` (exact
  id→deleted-parent-hash pair) so the break is documented, not laundered. Rows age
  out to R2 at >90 days via the normal retention sweep (below).
- **The cascade only reaches compound-core; every other DB + R2 + the Resend
  audience must be wiped explicitly.** `deleteUserD1Rows` deletes the core
  `profiles` row (FK `ON DELETE CASCADE` erases all owned core tables — accounts,
  categories, transaction_splits, budgets, goals, debts, `device_tokens` (FK to
  profiles), coach_connections on BOTH coach_id+customer_id, …), then issues
  explicit DELETEs against the SEPARATE compound-ledger, compound-sessions, AND
  compound-notifs databases, where no cross-DB cascade applies. **The explicit
  non-core deletes are DERIVED from the user-data registry**
  (`lib/lifecycle/user-data-registry.ts`) — the single source of truth for where
  user data lives + how it's erased + whether it's exported. Every user-keyed
  table in a non-core DB is an `explicit_d1` entry there: compound-sessions
  (`session_notes`, `client_invitations`, `coach_action_items`, `coach_messages`,
  `coach_goal_proposals`, `coach_meeting_cadences`, `coach_assignments` — matched
  on `coach_id OR client_id`/`accepted_by_user_id` so the row goes whether the
  deleted user was the coach or the client), compound-ledger (`transactions`,
  `transaction_monthly_summary`, `transfer_pairs`, `account_holdings`,
  `recurring_streams` — `user_id`; `transactions_fts` self-cleans via the AFTER
  DELETE trigger), and compound-notifs (`notifications` — which can quote
  financial figures — + `push_subscriptions` (PII); the table moved out of core
  in the 2026-05-26 cutover, so it is NOT core-cascaded). **A new user-keyed
  table in any non-core DB MUST be added to the registry**, or it silently leaks
  past account deletion — `__tests__/lib/lifecycle/user-data-registry.test.ts`
  scans the SQL schema and FAILS CI until the table is classified (this is how
  the previously-leaking `coach_assignments` was caught), and `deletion.test.ts`
  pins the derived deletes. The same registry drives the GDPR export, so the two
  can no longer drift (the export reads `notifications` from compound-notifs, not
  core).
- **R2 objects + the marketing contact are erased too.** The deletion sequence
  runs `deleteUserR2Objects(userId)` (a `delete-r2` workflow step) BEFORE
  `delete-d1` — it captures the avatar key(s) off `profiles`/`coach_profiles`
  (deleted by the cascade) and lists+deletes the user-prefixed R2 namespaces
  (`archives/transactions/<id>/`, `exports/<id>/`, `reports/<id>/`) plus the
  avatar object(s). After the D1 wipe, `removeMarketingContactForUser(email)`
  (a `remove-marketing` step) drops the user from the Resend marketing audience
  (GDPR erasure). Both are idempotent + best-effort.
- **Deleting a household OWNER must free their partners FIRST.** `households.owner_id`
  is FK `ON DELETE CASCADE` on `profiles(id)`, so deleting an owner's profile also
  deletes the `households` row — but `profiles.household_id` has NO FK (app-enforced),
  so a partner would be left pointing at a now-deleted household and silently degrade
  to solo scope (wrong budget/transaction/category scoping) with no error.
  `deleteUserD1Rows` therefore calls `releaseHouseholdPartners(userId)` BEFORE the
  `profiles` DELETE: it nulls `household_id` + resets `household_role='member'` for
  every OTHER member of a household this user owns (no-op for a plain member's
  deletion) and busts each freed partner's scope/profile/gate cache so the downgrade
  is immediate. Pinned by `__tests__/lib/lifecycle/deletion.test.ts` (COMP-2).
- **Bank disconnection erases that bank's data.** Revoke the Plaid token, delete
  associated transactions + account records, audit-log it.
- **Transactions hot window is 24 months in D1; older rows live in R2** as gzipped
  NDJSON at `archives/transactions/<userId>/<YYYY-MM>.ndjson.gz`, with permanent
  `transaction_monthly_summary` aggregates kept in D1 forever.
- **R2 objects are never auto-deleted by the app.** If 7-year compliance retention
  is needed, configure an R2 bucket lifecycle policy in the Cloudflare dashboard —
  do not add a delete job.
- **`webhook_events` in failed/dead_letter/received status are NEVER deleted** —
  only flagged (`flagged_for_review_at`) at 90 days. Only `processed` rows are
  archived + deleted at 90 days.
- **Any code path that INTENDS to surface raw detail beyond 24 months MUST fall
  back to R2.** The pattern is `isArchivedMonth(month)` +
  `loadFromArchive(R2, userId, month)`. CSV export
  (`app/api/transactions/export/route.ts`) and PDF export
  (`app/api/transactions/export-pdf/route.ts`) already do this; any new
  long-range reader must too.
- **In-app transaction browsing + FTS search are hot-window-only (24 months) by
  design — this is intentional, not a missing R2 fallback.** The interactive
  list (`app/api/transactions/route.ts`, and its mobile mirror), category
  drill-downs, and full-text search query ONLY the hot D1 table, so once a month
  is archived its individual rows disappear from in-app browsing/search. Older
  detail is NOT lost: it is recoverable via **Export** (CSV/PDF, which read R2)
  and its per-category totals persist in `transaction_monthly_summary` forever.
  Do NOT "fix" the list route by adding the R2 fallback — R2 archives are
  per-user NDJSON blobs with no filter/sort/search/household-merge, so backing
  the interactive list with them would mean reimplementing all of that in
  application code over decompressed JSON (the reason it's export-only). If a
  list/search query is filtered to an all-archived range and returns empty, the
  UI shows an archive-aware EmptyState pointing to Export (see
  `components/transactions/` empty state), never a bare "No transactions."
- **Long-range aggregates read `transaction_monthly_summary`, not raw rows.**
- **The self-serve data export covers EVERY owned-data table.** The Privacy
  Policy promises an export of "every record we hold for your account", so the
  `TABLES` list in `lib/lifecycle/data-export.ts` must gain an entry whenever a
  new user-keyed table ships (the budget-method tables from Sprints 1–5 —
  `budget_setup` incl. archived rows, `fixed_bills`, `sinking_funds`,
  `zero_based_*`, `fifty_thirty_twenty_*`, `custom_method_*`,
  `budget_method_history` — were added 2026-06-11; export `schema_version` is
  3). **2026-06-29 (COMP-3):** ten post-Sprint-5 user-keyed tables that had
  shipped WITHOUT an export entry were added — `pay_schedules`,
  `planned_cashflow_events`, `recurring_overrides`, `recurring_streams` (lives in
  compound-**ledger**), the full envelope set (`envelope_buckets`,
  `envelope_ledger`, `envelope_transaction_mappings`), and the mapping
  intelligence (`method_mapping_rules`, `method_category_links`,
  `merchant_automap_overrides`). Sensitive columns (encrypted tokens,
  coach-private notes, the recurring-stream raw Plaid blob) stay excluded via the
  per-table column allow-list. A regression test in
  `__tests__/lib/lifecycle/data-export.test.ts` asserts every post-Sprint-5 table
  is queried so a future SAR omission fails CI.

## Retention schedule

Runs nightly at **02:00 UTC** inside `runDailyCron` (`src/workers/cron/daily.ts`)
— no separate retention worker.

| Action | Source | Target | Threshold |
|---|---|---|---|
| Archive + delete | `audit_log` | R2 NDJSON `archives/audit/<YYYY>/<MM>/` in the **object-locked `compound-audit` bucket** (`R2_AUDIT`, indefinite retention — immutable; falls back to `R2`/`compound-files` until the binding is deployed) | > 90 days |
| Archive + delete | `transactions` (compound-ledger) | R2 NDJSON + `transaction_monthly_summary` upsert | > 24 months |
| Archive + delete | `webhook_events` (processed) | R2 NDJSON `archives/webhooks/<YYYY>/<MM>/` | > 90 days |
| Flag for review | `webhook_events` (failed/dead_letter/received) | set `flagged_for_review_at` | > 90 days — NEVER deleted |
| Archive + delete | `email_events` (bounces + complaints) | R2 NDJSON | > 1 year (sender-reputation evidence) |
| Archive + delete | `email_events` (other types) | R2 NDJSON | > 90 days |
| Archive + delete | `session_notes` (compound-sessions) of **cancelled coaches** | R2 NDJSON `archives/session-notes/<coachId>/` (ciphertext as stored — unreadable without `DATA_ENCRYPTION_KEY`) | coach `cancelled_at` > 90 days; active/trialing coaches never touched (`archiveCancelledCoachSessionNotes`) |

## Archive job behavior (`archiveOldTransactions`)

1. Find transactions where `date < first-of-month-24-months-ago`.
2. Group by `(user_id, month)` — up to 200 groups per cron invocation (bounded so
   the worker CPU budget is never blown; a first-time backlog drains over several
   ticks).
3. Per group: stream NDJSON to R2 → upsert `transaction_monthly_summary` →
   `DELETE` raw rows from D1. FTS5 triggers cascade automatically.

## D1 size monitoring + 10 GB ceiling

`checkD1Sizes` runs daily in the same cron and writes to KV:

| Threshold | Action |
|---|---|
| 8 GB (warn) | `alert:db_size:<dbName>:<date>` in KV → admin banner |
| 9.5 GB (shard) | `alert:db_shard_needed:<dbName>` (no TTL) until cleared after sharding |

**Archival-stall detection:** `archiveOldTransactions` writes a
`metrics:archiveHealth` record to KV every run (`stalledDays`,
`groupsProcessed`, `rowsArchived`, `groupsRemaining`, `at`).
`checkArchiveStall` (cost-alerts) emails the admin when the archive runs 2+
consecutive nights archiving nothing while a backlog exists, or when the
record goes 48h+ stale (archival throwing before its health write). This
pages the operator at the cause instead of months later at the 8 GB size
warning — a stalled archive is otherwise indistinguishable from organic
growth.

At 9.5 GB, the preferred response is the Stage-3 Postgres + Hyperdrive flip
(docs/scale-roadmap.md). The pure-CF fallback is a **user-hash bucket split**
through the live seam (`lib/db/ledger.ts`): `ledgerBucket(userId)` maps each
user to one of 256 fixed logical buckets and `BUCKET_MAP` maps buckets to
physical D1 bindings, so each user's ledger lives wholly on one shard and
per-user reads never fan out. Procedure:
[docs/ledger-sharding-runbook.md](../docs/ledger-sharding-runbook.md).

## Edge cases & rationale

- **The 24-month cutoff is deliberately aggressive** so we should never hit 9.5 GB
  before product-market fit; sharding is a one-week project, not an emergency.
- **Data minimization.** Store only actively-used fields — no hoarding Plaid
  response fields. Plaid tokens are deleted immediately on disconnection.

## Implemented by

- `src/workers/cron/daily.ts` — `runDailyCron`: `archiveOldTransactions`,
  `checkD1Sizes`, retention sweeps, orphan detection, cost checks
- `src/workers/workflows/account-deletion.ts` + `/api/account/delete`,
  `/api/jobs/hard-delete`, `/api/internal/account-deletion/step`
- `lib/lifecycle/deletion.ts` — step helpers incl. `cancelBillingForUser`
  (processor cancel before the D1 wipe)
- `lib/plaid/revoke.ts` — token revocation on delete/disconnect
- `lib/billing/provider.ts` `cancelImmediately` + `lib/billing/providers/paddle.ts` — immediate processor cancel used by deletion
- `lib/db/ledger.ts` — the ledger seam (`ledgerForUser`, `allLedgerShards`, `BUCKET_MAP`)
- `app/api/transactions/export/route.ts` — R2 fallback reference impl
- [docs/data-retention.md](../docs/data-retention.md),
  [docs/ledger-sharding-runbook.md](../docs/ledger-sharding-runbook.md)

## Tests

- `__tests__/` archive/retention/deletion suites (jest)
