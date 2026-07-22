# Database & Migrations

## Purpose

All application data lives in **six Cloudflare D1 databases**. D1 has no RLS, no
native partitioning, and a 10 GB-per-database ceiling. This spec defines the
database boundaries, the migration discipline that prevents schema drift, and the
query rules that keep plans flat at scale.

## Invariants

- **Six D1 databases, each with a clear owner of data:**

  | DB | Owns |
  |---|---|
  | `compound-core` | live app state (profiles, accounts, plaid_items, categories, budgets, goals, debts, splits, hsa_reimbursables, planning_settings, coach_connections, coach_invoices, coach_services, coach_onboarding_progress) |
  | `compound-ledger` | transactions + holdings + `transaction_monthly_summary` + recurring_streams |
  | `compound-audit` | `audit_log` + `webhook_events` + `email_events` + `email_send_counters` + `coach_nurture_enrollments` (0125 — email-pipeline state for non-user leads) + `coach_reengagement_enrollments` (0135 — applied-but-no-plan coach drip state) + `budget_reallocations` + `failed_webhooks` |
  | `compound-sessions` | coach↔client interaction tables (coach_profiles, session_notes, invitations, messages, etc.) |
  | `compound-cache` | global cross-user cache (`merchant_intelligence`, `fund_metrics`) |
  | `compound-notifs` | per-user notifications |

- **D1 has no RLS — every query filters by `user_id` explicitly,** from the
  verified session. See [security.md](security.md).
- **No ad-hoc DDL, ever.** Every `ALTER`/`CREATE TABLE`/`CREATE INDEX` lands as a
  new numbered file under `src/db/migrations/NNNN_*.sql` and is applied to **every
  environment** (prod + dev). Hand-running DDL against one env caused the
  2026-05-23 `no such column` drift. After applying, audit other envs with
  `SELECT sql FROM sqlite_master WHERE type='table' AND name=...` for parity.
- **Every migration file declares its target DB.** One of the first 5 lines must
  carry `-- Apply to: compound-<db>` (the migrate script scans lines 1–5 — see
  `scripts/migrate.mjs`). The script routes on this comment and ERRORS if it's
  missing.
- **Migrations are applied via `npm run migrate[:dev]`** (idempotent — tracked in a
  `schema_migrations` table per DB; already-applied files are skipped). This is
  step 0 of every deploy, to BOTH envs for a full deploy. See CLAUDE.md "Deploy
  Procedure".
- **Numbering is monotonic and never reused.** Next free zero-padded `NNNN_`
  prefix. Duplicate numbers broke lexical ordering before; racing PRs must bump.
  (Note: a few duplicate numbers exist historically — `0018`, `0019`, `0021b`,
  `0050b`, `0051b` — do not add more; pick the next clean integer.)
- **Per-env DB names:** prod uses the plain name (`compound-core`); dev appends
  `-dev`. The `--env dev` flag handles this.

## Query rules (enforce in review)

- **Never `SELECT *`.** Spell out columns. (`webhook_events` columns are hoisted to
  `WEBHOOK_EVENT_COLUMNS` in `lib/queue/webhook-events.ts` — copy that trick.)
- **Always filter by `user_id` first** on user-scoped queries (composite index
  needs it leading).
- **Always set a `LIMIT`,** even on admin pages.
- **Cursor pagination, not OFFSET** — `where (date, id) < (last_date, last_id)
  order by date desc, id desc`.
- **D1's real bound-parameter cap is ~100 per statement, not SQLite's generic
  ~999.** Every dynamic `IN (...)` list MUST chunk at ≤90 minus any other
  bound params on the same statement (leading `user_id`/scope binds, SET
  values, etc.), batching chunked writes via `db.batch()` in one round trip
  where the chunks are writes. This was followed ad hoc but never written
  down here — three 2026-07-10 audit bugs shipped precisely because of that:
  an unchunked bulk transaction-categorize/delete/exclude ([lib/mutations/transactions.ts](../lib/mutations/transactions.ts)),
  an unchunked splits loader ([lib/transactions/splits.ts](../lib/transactions/splits.ts)),
  and Plaid's `deleteTransactions` ([lib/plaid/sync.ts](../lib/plaid/sync.ts))
  binding `data.removed` straight into `IN (...)` on both its SELECT and
  DELETE — the last one threw `too many SQL variables` mid-sync and, because
  the cursor had already advanced, wedged the Item's sync permanently.

### Row caps (rule of thumb)

| Surface | Cap |
|---|---|
| `/app/transactions` | 100 / page |
| `/app/analytics` 6-month window | 2,000 |
| `/api/transactions/export` | 5,000 |
| Admin user/subscription list | 500 |
| Single-row lookup (`assertCoachAccess`) | 1 (`.maybeSingle()`) |

## Index conventions

Every owned-data table gets: (1) composite `(user_id, <time/sort> desc)`,
(2) composite/single index on every FK, (3) partial indexes for nullable lookups
(e.g. `transactions_plaid_idx on (plaid_transaction_id) where ... is not null`).

## Sessions API (read-your-writes)

Writes obtain a session via `openWriteSession(env.DB_*)` (forces primary) and flush
the bookmark cookie via `flushBookmark(session)` before returning, so a user reads
their own write on a replica. The shared parameter type is `D1Queryable` (satisfied
by `D1Database` and `D1DatabaseSession`). Shared write SQL lives in `lib/mutations/`
— see [budgets-goals-debts.md](budgets-goals-debts.md) and CLAUDE.md "Mobile API".

**Transient-error retry (single statements).** Every single-statement D1 call
made through `createSession()` (`exec`/`first`/`all` in `lib/db/session-db.ts`) is
wrapped in a bounded retry (3 attempts, 50ms jittered back-off) on transient D1
infrastructure errors — `D1_ERROR: Network connection lost`, "…caused object to
be reset" (matched on the suffix: D1 emits both "storage caused object to be
reset" and the longer "storage operation exceeded timeout which caused object to
be reset", seen in prod 2026-07-22), DO code-update resets, and generic internal
errors (`isTransientD1Error`). Deterministic SQL failures (constraint/syntax/no-such-
column) are NEVER retried — they'd fail identically. A single D1 statement is
effectively transactional, so re-running one of these blips is safe (the prior
attempt did not commit). `batch()` is intentionally NOT wrapped — re-running a
partially-applied multi-statement batch is unsafe. **Blanket coverage at the ledger seam:** `ledgerForUser()` /
`allLedgerShards()` return their binding through `retryingBinding()`
(`lib/db/session-db.ts`), so EVERY single-statement ledger call
(`prepare().bind().first/run/all/raw`) retries transient blips automatically —
no per-call-site wrapping, and no double-wrap when a wrapped binding is passed
to `createSession()` (its `withSession()` passes through to the raw binding).
`batch()` also passes through un-retried, unwrapping statements prepared from
the wrapped binding back to their real objects first. Do NOT hand-wrap ledger
queries in `withD1Retry` — that nests retries (3×3 attempts). For the OTHER
bindings (DB_CORE etc.) there is no resolver seam; `withD1Retry` is exported
for page-critical statements there (ones with no `.catch` fallback, whose
failure fails the whole render) — first applied to `/app/transactions` after a
prod `D1_ERROR: internal error` failed its main txn SELECT (2026-07-22), then
pre-emptively to the dashboard + budget pages' DB_CORE queries.

## Connection model

The Supabase JS client uses the REST endpoint (auth only) — there is no direct
Postgres pooling concern for app code. Raw-Postgres processes (none in normal app
flow) would use the transaction-mode pooler; DDL would use the direct connection.
(D1 is the app database; this note is for any out-of-band Supabase admin work.)

## Edge cases & rationale

- **`compound-ledger` is the only unbounded DB** and is kept small by the 24-month
  archive job. At the 9.5 GB alarm the preferred response is the Postgres flip
  (docs/scale-roadmap.md Stage 3); the pure-CF fallback is a user-hash bucket
  split via the `BUCKET_MAP` seam in `lib/db/ledger.ts`
  (docs/ledger-sharding-runbook.md). All ledger access MUST go through
  `ledgerForUser` / `allLedgerShards` — never `env.DB_LEDGER` directly
  (eslint-enforced). See [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
- **Append-only log/audit tables are pruned by `cleanupLogs` in the daily cron**
  (`src/workers/cron/daily.ts`, 2026-06-29). Each is a bounded `DELETE` on its
  timestamp column: `notification_log` (`sent_at`, 365d), `weekly_wins` +
  `budget_health_scores` (`created_at`, 730d), `user_activity_days`
  (`first_seen_at`, 730d — the day-level engagement ledger, migration 0128),
  and `merchant_intelligence_audit`
  + `fund_metrics_audit` (`called_at`, 30d — these two had schema comments
  PROMISING 30-day retention that no code delivered until now).
  (`plaid_item_errors` left the list 2026-07-01 — the table was dropped by
  migration 0116 after its only writer, the dead error-classifier module, was
  deleted.) Any new user-keyed log/audit table that accretes without
  a primary-data purpose belongs in the `LOG_RETENTION` list, or it grows
  unbounded toward the 10 GB cap (pinned by `daily-retention.test.ts`).
- **The daily D1 size monitor (`checkD1Sizes`) covers all SIX databases.**
  `compound-notifs` + `compound-cache` were omitted at split time and grew
  invisibly; both are now size-checked (their `DB_*_ID` vars added to
  `wrangler.consumer.jsonc`). Add each new ledger shard's `*_ID` here too.
- **Tables migrated between DBs** leave a drop companion (e.g. `0021b`, `0050b`) —
  apply both halves to the right DBs.
- **Base schema files stay in lockstep with migrations (drift guard).** The six
  `src/db/schema/*.sql` files are BOTH the documented base schema and the DR
  runbook's recreate source, so a migration that adds a table/column/index MUST
  fold it back into the matching base file — otherwise a
  mark-applied-without-running (`migrate:seed`) recreate ships without it →
  runtime "no such column/table". They are now reconciled to migrations-applied
  state and pinned by `__tests__/db/schema-drift.test.ts`, which replays every
  migration on top of the base file and fails on any add-direction drift, naming
  the exact missing object. **One allow-listed exception:** `accounts.home_value_*`
  (+ `idx_accounts_home_value_autosync`, migration 0106) is deliberately NOT
  folded into `core.sql` — migration 0082 rebuilds `accounts` via `INSERT INTO
  accounts_new SELECT * FROM accounts`, so a post-0106 (22-column) snapshot in
  the base file would break replaying 0082. The run-migrations recreate still
  yields the full 22-column `accounts` (0082 rebuild → 0106 ALTER); only
  `migrate:seed` lacks them. Remove the allow-list entry only once 0082's
  `SELECT *` is made column-explicit (a note lives in `core.sql`'s accounts table).

## Implemented by

- `src/db/schema/{core,ledger,audit,sessions,cache,notifs}.sql` — base schema
- `src/db/migrations/NNNN_*.sql` — incremental migrations
- `scripts/` migrate script (reads `-- Apply to:` comment; `schema_migrations`)
- `lib/db/` — `server-session` (`openWriteSession`, `flushBookmark`, `D1Queryable`),
  `ledger.ts` (the `ledgerForUser` / `allLedgerShards` seam)
- `wrangler.jsonc` / `wrangler.consumer.jsonc` — D1 bindings (both workers)

## Tests

- `__tests__/` DB/mutation suites; migration parity verified at deploy time
