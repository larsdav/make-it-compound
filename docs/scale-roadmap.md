# Scale roadmap — the data tier past ~1M users

This is the long-term plan for scaling Make It Compound's **data tier**. The
compute/edge layer (Workers, KV, R2, Durable Objects, Queues) scales
effectively forever and is **not** part of this plan — only the database tier
moves. Nothing here should be built before its trigger fires; the only thing
landed today is the `ledgerForUser` seam (Stage 0).

## The wall

D1 caps each database at **10 GB (immutable)** and is explicitly a
"many small per-tenant databases" store, not a place for one giant table.
`compound-ledger.transactions` is the only unbounded grower: at ~1M users ×
~100 txns/mo × 24-month hot window ≈ **2.4B rows ≈ 0.5–1.5 TB** (with the FTS5
index) — 50–150× a single D1. That's the wall, and it's the only hard one.

## The defining decision: Postgres, not per-user sharding

Three stores could hold transactions at scale: user-hash **D1 shards**,
per-user **Durable Object SQLite**, or **Postgres behind Hyperdrive**. For this
app the **coach platform** decides it: coaches read across *many clients'*
transactions, so any per-user-isolated model (DO-per-user, D1-shard-per-user)
turns every coach read and all analytics into a cross-shard fan-out. **Postgres
+ Hyperdrive** handles cross-tenant reads natively and we're already on Supabase
Postgres for auth. So the long-term OLTP store is Postgres+Hyperdrive; the
256-shard-D1 design in [ledger-sharding-runbook.md](./ledger-sharding-runbook.md)
is the *fallback* (stay pure-CF), not the primary path.

## Target end state (multi-million users)

Three data shapes, three homes; compute unchanged:

| Shape | Examples | Home |
|---|---|---|
| Hot OLTP | a user's recent transactions, balances, coach reads | **Postgres (Supabase) + Hyperdrive** |
| Analytical / history | reports, long-range trends, cross-user analytics | **R2 + Apache Iceberg (R2 Data Catalog), queried by R2 SQL** |
| Small relational core | profiles, subscriptions, coach_* | **D1** (read-replicated; stays — it's small) |

Unchanged at every stage: Workers (render/API), KV (cache), R2 (blob/archive),
Durable Objects (realtime), Queues (async), Supabase (auth).

## Staged roadmap (triggered by scale, not calendar)

**Stage 0 — now, pre-PMF.** The `lib/db/ledger.ts` seam (`ledgerForUser` /
`allLedgerShards`) so the eventual store swap is one file, not ~140 call sites.
Keep archival aggressive (24-mo cutoff). Cron fan-out + heartbeat already
landed. **Build no infrastructure.**

**Stage 1 — ~50–100k MAU (8 GB warn approaching).** D1 read replication on
`compound-core` (config flag, GA). Drive AI categorization cache hit-rate toward
95%+ via `merchant_intelligence`. Fan out the remaining batch jobs (nightly
`archiveOldTransactions` is next after the crons). Relieve pressure; decide
nothing structural.

**Stage 2 — ~hundreds of k (8 GB warn fires).** Stand up the analytics tier
first (additive, low-risk): stream transactions to **R2 Iceberg via Pipelines**,
move long-range reports + cross-user analytics to **R2 SQL**. This removes
analytical load from the ledger and buys runway. Begin **dual-writing**
transactions to Postgres behind the seam (reads still from D1).

**Stage 3 — ~1M (9.5 GB shard alarm).** Flip `ledgerForUser` to
**Postgres + Hyperdrive**; online backfill per the runbook's per-bucket pattern
(dual-write → copy → verify → flip → drop). Move `audit_log` to Iceberg
(append-only — ideal fit). D1 now holds only the small core tables; the 256-D1
shard cluster is never built.

**Stage 4 — multi-million.** Scale Postgres horizontally (Citus / per-region
replicas); dedicated vector DB if Vectorize limits bite; dedicated inference
provider if Workers AI depth/SLA isn't enough; multi-region active-active.
Renegotiate Plaid / Resend / Supabase enterprise tiers (contracts, parallel to
the engineering).

## Why it's safe

Each stage is independently valuable and reversible. The expensive Stage 3
migration is de-risked by Stage 2 (analytics already offloaded, dual-write
proven, seam in place). We never operate a hand-rolled distributed database.

## Non-data tracks (parallel, contract-driven)

- **Plaid** ≈ $1.2M/mo at 1M users (4 accts × $0.30) — enterprise contract,
  not a technical blocker. Watch coach-tier margins + the planned
  `covers_client_subscriptions` perk.
- **AI categorization** is the sleeper cost (per-transaction inference) — the
  `merchant_intelligence` cache is the lever; push hit-rate up before scaling.
- **Resend / Supabase** — enterprise tiers; pace email sends against rate limits
  (the monthly-report fan-out already spreads the 1st-of-month burst).
