# DB split plan

> **Current data-model state lives in [`docs/architecture/04-data-model.md`](architecture/04-data-model.md).**
> That file is the authoritative reference for the six D1 databases, their bindings, and schema ownership.
> This file is retained as the migration/cutover log and operating notes — including the key
> operating distinction that **`compound-cache` is wipeable** (worst case is re-enrichment cost)
> while **`compound-notifs` carries live data and must be treated like `compound-core`**.

Current D1 inventory + staged moves. Infra setup landed 2026-05-26; the
staged cutovers below are now **complete** (refreshed 2026-06-10 — the
previous version of this file still listed the notifications and
budget_reallocations cutovers as TODO).

## Today

| DB | Holds |
|---|---|
| `compound-core` | per-user app state: profiles, households, household_invitations/share_links, accounts, plaid_items, plaid_orphaned_items, categories, category_rules, budgets, goals, savings_goal_contributions, debts, debt_payments, net_worth_snapshots, transaction_links/splits, subscriptions, coach_profiles, coach_subscriptions, coach_connections, coach_access_log, notification_preferences/log, pay_schedules, mfa_recovery_codes, active_sessions, … (see `src/db/schema/core.sql`; the `notifications` + `budget_reallocations` CREATE blocks there are historical baseline — both tables were dropped from core by migrations 0020/0021b) |
| `compound-ledger` | transactions, transaction_monthly_summary, transfer_pairs, account_holdings. 24-month hot window with R2 archive (audit doc). |
| `compound-audit` | audit_log, webhook_events, email_events, email_send_counters, cost_alert_history, failed_webhooks, **budget_reallocations** (moved here by 0021; plaid_item_errors dropped by 0116). R2-archive lifecycle for audit_log + processed webhook_events. |
| `compound-sessions` | coach↔client interaction data: session_notes (encrypted), client_invitations, coach_messages, coach_action_items, coach_goal_proposals, coach_meeting_cadences. |
| `compound-cache` | merchant_intelligence (+_audit) — Plaid Enrich cache, global cross-user; fund_metrics (+_audit) — investment projection data. Wipeable. |
| `compound-notifs` | **notifications** — canonical since the 2026-05-26 cutover (migration 0020 dropped the core copy). NOT wipeable. |

## Completed cutovers

### Plaid Enrich (`compound-cache`)
- ✅ DBs created (cache prod `c03bd0a5-60a3-4fcd-84fc-9a610bb410a9`, dev `f97bdcd3-cc0e-4fa4-b189-dfec58853155`), bindings on both workers, `CompoundEnv` extended
- ✅ `lib/plaid/enrich.ts` (live in prod), `lib/merchants/intelligence.ts`, `src/workers/cron/enrich-drain.ts` (`DAILY_ENRICH_BUDGET = 250/day`)
- ✅ Plaid sync consults the cache + prefers cached `logoUrl`
- ✅ Admin dashboard tile ("Merchant Enrichment Cache" on `/admin`; `lib/admin/metrics.ts fetchEnrichMetrics()`)

### `notifications` → `compound-notifs`
- ✅ DBs created (prod `3a0852ec-3435-4d77-86f2-007e82f7fb7d`, dev `55062663-80ea-4a12-ab6c-643e3062c3a8`); backfilled via wrangler export/execute
- ✅ All reads + writes target `DB_NOTIFS` exclusively (`lib/notifications.ts`, workers)
- ✅ Migration `0020_notifs_split.sql` dropped the table from compound-core
- **Retention is delete-based, not R2-archived** (deliberate deviation from the
  original plan): `cleanupNotifications` in `src/workers/cron/daily.ts` deletes
  dismissed rows after 30 days and stale-unread after 180. Notifications are
  low-value ephemera — revisit R2 archival only if a compliance need appears.

### `budget_reallocations` → `compound-audit`
- ✅ Migration `0021_budget_reallocations_to_audit.sql` (create on audit) +
  `0021b_drop_budget_reallocations_from_core.sql` (drop from core)
- ✅ Web Server Action (`app/(app)/_actions/budget.ts coverFromCategory`) writes
  `DB_AUDIT`, best-effort (move succeeds even if the history insert fails)
- ✅ REST mirror `POST /api/budget/cover` writes `DB_AUDIT` — **fixed
  2026-06-10**; it had kept writing the dropped core table, which made the
  mobile cover flow 500 *after* the money had already moved. Pinned by
  `__tests__/app/api/budget-cover.test.ts`.

## Possible future moves (not planned)

- **`session_notes` and the other coach tables already live in
  `compound-sessions`** (see memory `coach-tables-in-sessions`) — no further
  move needed; new coach↔client interaction tables belong there too, to
  preserve compound-core's 10 GB runway.
- Nothing else is staged. Next candidates would follow the same pattern:
  create on target → backfill → flip code → smoke-test → drop from source via
  a paired migration (see 0020/0021 for the template).

## Operating notes

- New tables in any database MUST go through `src/db/migrations/NNNN_*.sql`
  files with a `-- Apply to: compound-<db>` comment. No ad-hoc DDL.
- `npm run migrate[:dev]` applies pending files to all six DBs for the env;
  split-DDL migrations (like 0021/0021b) carry per-DB `Apply to:` comments so
  the runner routes each file correctly.
- `compound-cache` is wipeable; the worst case is paying to re-enrich.
- `compound-notifs` carries live data — treat it like `compound-core` for
  backup/care.
