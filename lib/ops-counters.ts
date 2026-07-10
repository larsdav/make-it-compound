/**
 * D1-backed atomic operational counters (table: ops_counters, compound-core,
 * migration 0134).
 *
 * Purpose: shared, high-write counters that feed operational tripwires and
 * breakers (the global daily AI-call budget, the Cloudflare-email health
 * counters). These previously lived in KV as get-then-put counters — but KV
 * has no atomic increment and caps sustained writes at ~1/sec per key, so
 * concurrent bumps (queue-consumer concurrency, inline Plaid-sync
 * categorization) raced and undercounted, silently weakening the breakers.
 *
 * A single-statement `INSERT ... ON CONFLICT DO UPDATE SET count = count + N`
 * is atomic under D1's single-writer semantics — the same pattern
 * email_send_counters already uses (lib/email.ts).
 *
 * NOT for per-user/hot-path counters: per-user KV keys scale fine and don't
 * contend (cardinality = users). This is only for GLOBAL keys where many
 * invocations bump the same row. DB_CORE is bound on both workers, so the
 * helper is callable from the main worker and the consumer alike.
 *
 * Failure semantics match the KV counters they replace: bump/read failures
 * are the caller's to swallow (these counters guard soft caps and alerts —
 * they must never take down the work they're metering).
 */

/** Atomically add `by` to `counterKey`, creating the row if needed. */
export async function bumpOpsCounter(
  db: D1Database,
  counterKey: string,
  by = 1,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ops_counters (counter_key, count, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(counter_key) DO UPDATE SET
         count = count + excluded.count,
         updated_at = excluded.updated_at`,
    )
    .bind(counterKey, by, new Date().toISOString())
    .run();
}

/** Read a counter's current value; missing rows read as 0. */
export async function readOpsCounter(
  db: D1Database,
  counterKey: string,
): Promise<number> {
  const row = await db
    .prepare(`SELECT count FROM ops_counters WHERE counter_key = ?`)
    .bind(counterKey)
    .first<{ count: number }>();
  return row?.count ?? 0;
}
