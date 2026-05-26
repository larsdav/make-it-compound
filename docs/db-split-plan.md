# DB split plan

Current D1 inventory + planned moves. Setup landed in commit `TBD`
(infra commit on 2026-05-26). The actual data cutovers are staged out
to avoid coordination risk.

## Today

| DB | Holds |
|---|---|
| `compound-core` | per-user state: accounts, plaid_items, categories, category_rules, budgets, goals, debts, recurring_overrides, coach_profiles, coach_subscriptions, coach_connections, session_notes, household_invitations, savings_goal_contributions, **notifications** (staged to move), **budget_reallocations** (staged to move), profiles, households, feature_flags, ... |
| `compound-ledger` | transactions + transaction_splits + transaction_monthly_summary. 24-month hot window with R2 archive (audit doc). |
| `compound-audit` | audit_log, webhook_events, email_events, email_send_counters, cost_alert_history. R2-archive lifecycle for audit_log + webhook_events processed entries. |
| `compound-sessions` | active_sessions, rate-limit buckets (in-process actually). |
| **`compound-cache` (new, 2026-05-26)** | `merchant_intelligence` — Plaid Enrich cache, global cross-user. Empty until enrich is enabled. |
| **`compound-notifs` (new, 2026-05-26)** | mirror of `compound-core.notifications` for the planned cutover. Empty today. |

## Already done

- ✅ `compound-cache` D1 created (prod `c03bd0a5-60a3-4fcd-84fc-9a610bb410a9`, dev `f97bdcd3-cc0e-4fa4-b189-dfec58853155`)
- ✅ `compound-notifs` D1 created (prod `3a0852ec-3435-4d77-86f2-007e82f7fb7d`, dev `55062663-80ea-4a12-ab6c-643e3062c3a8`)
- ✅ Schemas applied to all four
- ✅ `DB_CACHE` + `DB_NOTIFS` bindings on main worker + consumer worker, prod + dev
- ✅ `CompoundEnv` extended in `lib/db/env.d.ts`
- ✅ `lib/plaid/enrich.ts` — Plaid Enrich client (gated on `PLAID_ENRICH_ENABLED`)
- ✅ `lib/merchants/intelligence.ts` — cache lookup + queue placeholder
- ✅ `src/workers/cron/enrich-drain.ts` — drain pending rows (capped at `DAILY_ENRICH_BUDGET = 250/day`)
- ✅ Plaid sync consults the cache + prefers cached `logoUrl`

## Still TODO

### Plaid Enrich live cutover (when account is licensed)
1. `wrangler secret put PLAID_ENRICH_ENABLED` → `"true"` on **both** workers (main + consumer), both envs
2. Wire `runEnrichDrainCron` into `queue-consumer.ts` daily cron dispatcher (currently scaffolded but not invoked):
   ```ts
   if (dayOfWeek >= 0) jobs.push(runEnrichDrainCron(env));  // daily
   ```
3. Verify first enrich-drain pass via `wrangler tail` — expect `[enrich-drain] processed N rows`
4. Admin dashboard tile: count of `merchant_intelligence` rows by status + last 7 days of enrich audit

### `notifications` cutover (compound-core → compound-notifs)
Goal: shrink compound-core's growth and put notifications next to R2-archive lifecycle infra.

1. **Add dual-write** in every notification insert path (search `INSERT INTO notifications`). Pattern:
   ```ts
   await Promise.allSettled([
     env.DB_CORE   .prepare("INSERT INTO notifications ...").bind(...).run(),
     env.DB_NOTIFS .prepare("INSERT INTO notifications ...").bind(...).run(),
   ]);
   ```
2. Backfill historical rows in one wrangler exec:
   ```sql
   -- export from core, import to notifs (via wrangler d1 export + execute)
   ```
3. Run for 7 days of dual-write to catch any missed insert path
4. Flip read path: change `notifications` SELECTs to read from `DB_NOTIFS`
5. Drop reads from `DB_CORE.notifications` after a week of stability
6. Add a 30-day R2-archive lifecycle (mirror `audit_log` pattern in `src/workers/cron/daily.ts`)
7. Drop the table from compound-core via migration after a month with no reads

### `budget_reallocations` move (compound-core → compound-audit)
Same dual-write/read-flip pattern, smaller surface area (~3 insert paths). Lower priority — table is small and slow-growing.

### `session_notes` (potential — not yet planned)
Encrypted coach-private notes. Eligible to move if Compound for Coaches scales fast. Hold for now.

## Operating notes

- New tables in any database MUST go through `src/db/migrations/NNNN_*.sql` files. No ad-hoc DDL.
- Migrations apply per-database via `npx wrangler d1 execute <db-name> --remote --file=...` — repeat for dev + prod.
- `compound-cache` is wipeable; the worst case is paying to re-enrich.
- `compound-notifs` is NOT wipeable once it carries live data; once cutover is complete, treat it like `compound-core` for backup/care.
