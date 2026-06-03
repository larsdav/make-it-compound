/**
 * Ledger store resolver — the single place app code obtains a handle to the
 * database holding a user's transactions.
 *
 * Why this exists (the "seam"):
 *   Today `compound-ledger` is one D1 database and every caller could just
 *   reach for `env.DB_LEDGER`. But the transactions table is the only
 *   unbounded grower (D1 caps each database at 10 GB, immutable), so at scale
 *   it has to move — to user-hash D1 shards, to per-user Durable Object SQLite,
 *   or (the planned path for this app, because coaches read across many
 *   clients) to Postgres fronted by Hyperdrive. See docs/scale-roadmap.md and
 *   docs/ledger-sharding-runbook.md.
 *
 *   Routing every ledger access through this resolver means that migration is
 *   a change to THIS FILE, not to the ~140 call sites that read transactions.
 *   The whole arc — "D1 today, Hyperdrive-Postgres / DO-SQLite tomorrow" — is
 *   the body of `ledgerForUser`.
 *
 * Contract:
 *   • Per-user access  → ledgerForUser(userId, env)  (one user's transactions)
 *   • Cross-user access → allLedgerShards(env)        (maintenance/admin that
 *                                                       must touch every shard)
 *   NEVER read env.DB_LEDGER directly outside this module — the lint guard in
 *   eslint.config.mjs warns on it. A direct access is a call site the future
 *   migration would silently miss.
 *
 * Behavior today is byte-identical to a direct env.DB_LEDGER access: there is
 * one shard, so every bucket maps to DB_LEDGER.
 */

import type { D1Database } from "@cloudflare/workers-types";

/** Minimal env shape the resolver needs. Future physical shards are added as
 *  extra bindings here (e.g. DB_LEDGER_1) and referenced by BUCKET_MAP. */
export interface LedgerEnv {
  DB_LEDGER: D1Database;
}

/**
 * Logical bucket count — fixed FOREVER. Re-bucketing existing users is never
 * needed; only the bucket→binding map changes when a physical shard is added,
 * so picking a generous count up front (256) avoids a painful reshuffle later.
 */
export const LEDGER_BUCKET_COUNT = 256;

/**
 * Stable, synchronous hash of a user id → logical bucket [0, COUNT).
 * FNV-1a over the id's UTF-16 code units: deterministic across isolates and
 * cheap enough for the per-query hot path (no async crypto.subtle, ~36 iters
 * for a UUID — negligible next to any D1 round-trip).
 */
export function ledgerBucket(userId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % LEDGER_BUCKET_COUNT;
}

/**
 * Bucket → binding override map. EMPTY today: every bucket falls through to
 * DB_LEDGER, so the app runs on a single ledger database exactly as before.
 * When a shard is provisioned, map the moved buckets here (e.g. { 128:
 * "DB_LEDGER_1", … }) — and that, plus a backfill, is the entire code change.
 */
const BUCKET_MAP: Partial<Record<number, keyof LedgerEnv>> = {};

/**
 * Resolve the database holding `userId`'s transactions. Use this for every
 * per-user read/write of the transactions ledger.
 */
export function ledgerForUser(userId: string, env: LedgerEnv): D1Database {
  const binding = BUCKET_MAP[ledgerBucket(userId)] ?? "DB_LEDGER";
  return env[binding];
}

/**
 * Every physical ledger database. Cross-user maintenance (D1 size checks,
 * nightly archival, admin tooling) must iterate THIS rather than assume a
 * single binding — when the ledger shards, those passes need to cover all of
 * them. Today it returns the one database.
 */
export function allLedgerShards(env: LedgerEnv): D1Database[] {
  return [env.DB_LEDGER];
}
