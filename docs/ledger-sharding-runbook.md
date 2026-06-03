# Runbook — Sharding `compound-ledger` at the 9.5 GB threshold

**When this fires:** the daily cron (`checkD1Sizes` → `checkCostThresholds` in
[src/workers/cron/daily.ts](../src/workers/cron/daily.ts)) emails the admin
`[cost-alert] D1 size at X.XX GB — shard now` and sets the KV key
`alert:db_shard_needed:compound-ledger` (no TTL). Each D1 database is hard-capped
at **10 GB**; `compound-ledger` (the transactions table) is the only unbounded
grower, so it is the one that shards.

**Why it shouldn't fire early:** the nightly archive job (`archiveOldTransactions`)
holds the hot window to 24 months and rolls older rows to R2 + monthly
aggregates. If this alert fires well under millions of users, **first verify
archival is actually running** (check `cron.daily.completed` audit rows and the
`transaction_monthly_summary` row count) before sharding — a stalled archive
looks identical to organic growth.

The sharding machinery already exists: [LedgerRouter](../lib/db/ledger-router.ts)
fans reads across every shard whose `[startDate, endDate]` overlaps the query
window and writes to the current shard. The registry lives in KV under
`ledger:db:registry`. Adding a shard is a **config + binding** change, not a code
rewrite — a Worker cannot create a D1 at runtime, so the new database is
provisioned by hand via wrangler, then registered.

---

## Procedure

### 0. Confirm it's real
```powershell
npm run migrate:status            # confirms DBs reachable
# Inspect the cached size the cron alerted on:
npx wrangler kv key get "metrics:dbSizeBytes" --namespace-id <KV_CACHE id> --remote
```
If `bytes` is under ~9.5 GB or archival is lagging, fix archival first and clear
the KV alert key — do **not** shard.

### 1. Provision the next shard (wrangler — cannot be done from a Worker)
```powershell
# Prod
npx wrangler d1 create compound-ledger-2
# Dev (parallel resource so dev writes never touch prod)
npx wrangler d1 create compound-ledger-2-dev
```
Record the returned `database_id` for each.

### 2. Apply the ledger schema to the new shard(s)
The new shard needs the same tables/indexes/FTS triggers as the original. Apply
the ledger schema, then every ledger migration, to **both** prod and dev shards:
```powershell
npx wrangler d1 execute compound-ledger-2 --remote --file=src/db/schema/ledger.sql
# then each src/db/migrations/NNNN_*.sql whose `-- Apply to: compound-ledger`
# header matches, in ascending order
```
Confirm parity with the live shard:
```powershell
npx wrangler d1 execute compound-ledger-2 --remote `
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

### 3. Add the binding to both worker configs
In [wrangler.jsonc](../wrangler.jsonc) **and**
[wrangler.consumer.jsonc](../wrangler.consumer.jsonc), add the new D1 binding
alongside `DB_LEDGER` (e.g. `DB_LEDGER_2`), for both the top-level (prod) and
`env.dev` sections. The binding name is what `LedgerRouter.#resolveBinding`
looks up, so it must match the `binding` field you'll register in step 4.

### 4. Seal the current shard + register the new one
`LedgerRouter` keeps the registry in KV (`ledger:db:registry`). Seal the current
shard by stamping its `endDate` and append the new current shard. Use a one-off
admin script or `updateRegistry`:

```jsonc
[
  { "dbName": "compound-ledger",   "binding": "DB_LEDGER",   "startDate": "2024-01-01", "endDate": "2026-06-30", "isCurrent": false },
  { "dbName": "compound-ledger-2", "binding": "DB_LEDGER_2", "startDate": "2026-07-01", "endDate": null,         "isCurrent": true  }
]
```

Rules:
- **Date boundary is the cutover, not a backfill.** Existing rows stay in the old
  shard; new writes land in the new one. `readRange` already merges across both,
  so the split is invisible to callers. **Do not migrate historical rows** — that
  defeats the purpose and risks the 10 GB ceiling on the copy.
- `startDate` of the new shard must be `> endDate` of the sealed one, with no gap
  and no overlap, or range reads will double-count or miss a day.
- Set the boundary a few days in the **future** and deploy first, so the binding
  exists everywhere before any write is routed to it.

### 5. Deploy both workers (standard order)
Follow the deploy procedure in [CLAUDE.md](../CLAUDE.md) — migrations first, then
main worker, then consumer, dev before prod. The registry write in step 4 takes
effect immediately for every isolate that reloads it (it's read once per
`LedgerRouter` instance via `#load`).

### 6. Verify + clear the alert
```powershell
# A read spanning the boundary should return rows from both shards:
#   (exercise /app/transactions with a date filter crossing the cutover)
# Then clear the shard-needed KV flag so the admin banner drops:
npx wrangler kv key delete "alert:db_shard_needed:compound-ledger" --namespace-id <KV_CACHE id> --remote
```

---

## Notes & gotchas

- **Writes always go to the current shard.** `LedgerRouter.write` resolves
  `isCurrent` — there is never a write fan-out. Archival (`archiveOldTransactions`)
  reads the current shard's old rows; once a shard is sealed and fully past the
  24-month window it stops growing and eventually holds only archived-out rows.
- **The size cron alerts per-DB.** After sharding, the *old* shard stops growing
  but the *new* one starts; the 8 GB warn / 9.5 GB shard alerts apply to each DB
  independently, so the next shard event is for `compound-ledger-2`.
- **Don't reuse a binding name across shards** — `#resolveBinding` throws
  `no binding 'X' available` if the registry references a binding the worker
  config doesn't declare. Step 3 (binding) must precede step 4 (registry).
- This is scoped as a ~1-week project, not an emergency: the 24-month archive
  cutoff keeps the hot window flat, so the 9.5 GB alarm should arrive with months
  of runway before the 10 GB hard cap.
