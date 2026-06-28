# Runbook — `compound-ledger` at the 9.5 GB threshold

**When this fires:** the daily cron (`checkD1Sizes` → `checkCostThresholds` in
[src/workers/cron/daily.ts](../src/workers/cron/daily.ts)) emails the admin
`[cost-alert] D1 size at X.XX GB — shard now` and sets the KV key
`alert:db_shard_needed:compound-ledger` (no TTL). Each D1 database is hard-capped
at **10 GB**; `compound-ledger` (the transactions table) is the only unbounded
grower, so it is the one that hits the ceiling.

**Why it shouldn't fire early:** the nightly archive job (`archiveOldTransactions`)
holds the hot window to 24 months and rolls older rows to R2 + monthly
aggregates. If this alert fires well under millions of users, **first verify
archival is actually running** (check `cron.daily.completed` audit rows and the
`transaction_monthly_summary` row count) before doing anything structural — a
stalled archive looks identical to organic growth. A stall should page on its
own long before this alarm: `checkArchiveStall` (cost-alerts) emails when the
archive runs 2+ nights without progress against a backlog, or when its
`metrics:archiveHealth` KV record goes 48h+ stale — but verify anyway.

## Step 0 — Confirm it's real

```powershell
npm run migrate:status            # confirms DBs reachable
# Inspect the cached size the cron alerted on:
npx wrangler kv key get "metrics:dbSizeBytes" --namespace-id <KV_CACHE id> --remote
```

If the ledger is under ~9.5 GB or archival is lagging, fix archival first and
clear the KV alert key — do **not** proceed.

## Step 1 — Decide: Postgres flip (preferred) or D1 bucket split (fallback)

Per [scale-roadmap.md](./scale-roadmap.md), the **planned response to this alarm
is Stage 3: flip the ledger to Postgres + Hyperdrive** (cross-tenant coach reads
and analytics stay single-store; D1's 10 GB cap stops being a constraint
permanently). If Stage 2 ran on schedule, dual-writes to Postgres are already in
place and this is the flip, not a scramble.

The **D1 bucket split below is the pure-Cloudflare fallback** — use it only if
the Postgres track isn't ready and the ceiling is close. It buys one doubling of
headroom per split and keeps every per-user read single-shard, at the cost of a
real data backfill per split.

---

## Fallback procedure — D1 bucket split via `BUCKET_MAP`

All ledger access goes through the seam in
[lib/db/ledger.ts](../lib/db/ledger.ts): `ledgerBucket(userId)` hashes each user
to one of **256 fixed logical buckets**, and `BUCKET_MAP` maps buckets to
physical bindings (empty today — everything falls through to `DB_LEDGER`). A
split moves a contiguous set of buckets (e.g. `128–255`, ~half the users) to a
new database. Each user's entire ledger lives wholly on one shard, so per-user
reads (including coach reads of a client) never fan out; only cross-user
maintenance iterates `allLedgerShards`.

> **This is a data migration, not just config.** Unlike a date-range cutover,
> moved users' existing rows must be copied. All five ledger tables are
> user-scoped and move together: `transactions` (FTS index rebuilt by its
> insert triggers), `transaction_monthly_summary`, `transfer_pairs`,
> `account_holdings`, `recurring_streams`.

### 1. Provision the new shard (wrangler — cannot be done from a Worker)

```powershell
npx wrangler d1 create compound-ledger-2        # prod
npx wrangler d1 create compound-ledger-2-dev    # dev
```

Record the returned `database_id`s.

### 2. Apply schema + ledger migrations to the new shard(s)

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

### 3. Add the binding everywhere the seam needs it

In [wrangler.jsonc](../wrangler.jsonc) **and**
[wrangler.consumer.jsonc](../wrangler.consumer.jsonc) (top-level prod + `env.dev`
sections), add the `DB_LEDGER_2` D1 binding. In
[lib/db/ledger.ts](../lib/db/ledger.ts):

- add `DB_LEDGER_2` to the `LedgerEnv` interface,
- add it to `allLedgerShards` (size checks, nightly archival, and admin passes
  must cover it),
- do **not** touch `BUCKET_MAP` yet.

Also add `DB_LEDGER_2_ID` to the size cron's `SizedDb` list in
[src/workers/cron/daily.ts](../src/workers/cron/daily.ts) — a new shard must
not grow unmonitored.

Deploy both workers (standard order) so the binding exists everywhere **before**
any traffic is routed to it.

### 4. Backfill pass 1 (bulk copy)

Pick the buckets to move (e.g. `128–255`). With an admin script (wrangler /
REST API, off-Worker):

1. `SELECT DISTINCT user_id FROM transactions` on the old shard; compute
   `ledgerBucket(userId)` in JS (FNV-1a — import it from `lib/db/ledger.ts`,
   never reimplement) and keep users whose bucket is in the moved set.
2. For each moved user, copy their rows in all five tables old → new, chunked
   at ≤90 bound params per statement (D1 limit is 100).
3. Record a **watermark**: the wall-clock instant pass 1 started
   (`transactions.created_at` is the insert timestamp used for the delta pass).

Rows written by moved users *during* pass 1 land on the old shard — that's
expected; pass 2 catches them.

### 5. Flip `BUCKET_MAP` and deploy

```ts
const BUCKET_MAP: Partial<Record<number, keyof LedgerEnv>> = {
  // buckets 128–255 → DB_LEDGER_2
  ...Object.fromEntries(
    Array.from({ length: 128 }, (_, i) => [128 + i, "DB_LEDGER_2"]),
  ),
};
```

Deploy both workers. From this moment, moved users' reads **and** writes target
the new shard.

### 6. Backfill pass 2 (delta), immediately after the deploy

Copy old-shard rows for moved users with `created_at >=` the pass-1 watermark
(minus a safety margin of a few minutes), upserting by primary key so overlap
with pass 1 is harmless. Until pass 2 completes, moved users can't see rows
created in the pass-1→deploy window — **schedule the flip in a low-traffic
window and run pass 2 within minutes.**

Verify per-user row counts match across shards for a sample of moved users,
and exercise `/app/transactions` + a coach client view for a moved user.

### 7. Delete moved rows from the old shard + clear the alert

Delete moved users' rows from the old shard (same chunking; FTS delete-triggers
cascade). Then:

```powershell
npx wrangler kv key delete "alert:db_shard_needed:compound-ledger" --namespace-id <KV_CACHE id> --remote
```

---

## Notes & gotchas

- **`LEDGER_BUCKET_COUNT` (256) is fixed forever.** Re-bucketing existing users
  is never needed — only the bucket→binding map changes. Never change the hash
  or the count; either silently strands every user's data on the wrong shard.
- **Per-user reads never fan out.** A user (or a coach reading that client)
  always resolves to exactly one shard via `ledgerForUser`. Cross-user
  surfaces (admin tooling, archival, size checks) iterate `allLedgerShards`.
- **⚠️ HOUSEHOLD MEMBERS MUST CO-LOCATE ON ONE SHARD.** Many surfaces read a
  household's transactions with `WHERE user_id IN (scope.userIds)` routed
  through `ledgerForUser(scope.userIds[0])` — the household-aware dashboards,
  every budget-method spend helper (`compute*SpendForUsers`), the bucket
  drill-down, the coach roster, and the dashboard-agg cache all rely on this.
  If `ledgerBucket()` ever hashes two members of one household to different
  shards, that single-shard read silently MISSES the other member's spend
  (under-counts, no error). `ledgerBucket` hashes the raw `user_id`, so this is
  NOT guaranteed today. **Any future split MUST shard by `household_id`, not
  `user_id`** (hash the household id, fall back to the user id for solo users),
  OR back the ledger with Postgres (the preferred path, which has no shard
  boundary). Treat co-location as a hard precondition of the split, not an
  optimization. (Constraint added 2026-06-28 with household-aware budget
  methods; see specs/budget-methods.md §Method SPEND.)
- **Archival keeps running per shard.** `archiveOldTransactions` iterates
  `allLedgerShards`, so the 24-month window holds on every shard independently.
- **The size cron alerts per database.** After a split both shards keep
  growing (each holds live users); the 8 GB warn / 9.5 GB alarm applies to each
  — but if a *second* split is ever in sight, that is the unambiguous signal to
  execute the Postgres flip instead of splitting again.
- **The dev env splits too.** Run the same procedure against the `-dev`
  databases (the `env.dev` bindings) so dev and prod topology never diverge.
- This is scoped as a ~1-week project, not an emergency: the 24-month archive
  cutoff keeps the hot window flat, so the 9.5 GB alarm should arrive with
  months of runway before the 10 GB hard cap.

## History

- **2026-06-11:** rewritten around the `BUCKET_MAP` seam. The previous version
  described a date-range `LedgerRouter` (KV registry `ledger:db:registry`) that
  was never wired into the app's read/write path — following it would have
  provisioned a shard that received zero traffic. The router was deleted
  (recoverable from git history); `lib/db/ledger.ts` is the only seam.
