/**
 * One-shot backfill: insert merchant_intelligence placeholders for every
 * distinct merchant description that's ever appeared in transactions but
 * doesn't yet have a cache row.
 *
 * Why this exists: the cache-miss path (lib/merchants/intelligence.ts) only
 * fires during a Plaid sync. Transactions that landed before the cache
 * layer existed (or for any merchant a sync didn't see this session)
 * never queue an enrich job. Running this once after enabling Enrich
 * + applying migration 0024 ensures historical merchants get enriched
 * too. The daily enrich-drain cron picks up the placeholders at its
 * configured budget (250/day → $0.50/day max).
 *
 * Idempotent: ensurePlaceholder() uses INSERT OR IGNORE. Safe to re-run.
 *
 * Gated behind JOBS_TRIGGER_SECRET. Returns the count of placeholders
 * inserted + skipped so ops can verify progress.
 */
import { NextRequest, NextResponse } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import { ensurePlaceholder, merchantIdFor } from "@/lib/merchants/intelligence";

export const runtime = "edge";

// Per-batch query cap. Reads from compound-ledger come back via D1's
// 100k-row max; we still page in chunks of MAX_BATCH so a multi-GB
// transactions table doesn't OOM the worker.
const MAX_BATCH = 5000;

export async function POST(req: NextRequest) {
  const env = await getEnvAsync();

  const auth = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${env.JOBS_TRIGGER_SECRET ?? ""}`;
  if (!env.JOBS_TRIGGER_SECRET || auth !== expected) {
    // 404, not 401 — don't confirm the endpoint exists to unauthenticated callers.
    return new NextResponse(null, { status: 404 });
  }

  // Pull every distinct (merchant_name OR name) from transactions. We
  // dedup in code because D1 can't easily do `DISTINCT COALESCE(a, b)`
  // efficiently — but the cardinality is bounded by unique merchants
  // (thousands), not transactions (millions), so the in-memory set is fine.
  const seen = new Set<string>();
  let offset = 0;
  let totalRows = 0;
  while (true) {
    const { results } = await env.DB_LEDGER
      .prepare(
        `SELECT DISTINCT IFNULL(merchant_name, name) AS desc
         FROM transactions
         WHERE IFNULL(merchant_name, name) IS NOT NULL
         LIMIT ? OFFSET ?`,
      )
      .bind(MAX_BATCH, offset)
      .all<{ desc: string | null }>();
    const rows = results ?? [];
    if (rows.length === 0) break;
    for (const r of rows) {
      if (r.desc) seen.add(r.desc);
    }
    totalRows += rows.length;
    offset += MAX_BATCH;
    if (rows.length < MAX_BATCH) break;
  }

  // For each unique description, check whether a merchant_intelligence
  // row already exists. Compute the id in batch (SHA-256 prefix), then
  // SELECT to find missing ones — saves N round-trips to ensurePlaceholder.
  const allDescs = Array.from(seen);
  const idsForDesc: Array<{ desc: string; id: string }> = [];
  for (const desc of allDescs) {
    const id = await merchantIdFor(desc);
    if (id) idsForDesc.push({ desc, id });
  }

  // Find which ids already exist. Chunked because D1 has a parameter
  // limit per prepared statement (~100 by default for the `IN` clause).
  const CHUNK = 80;
  const existing = new Set<string>();
  for (let i = 0; i < idsForDesc.length; i += CHUNK) {
    const slice = idsForDesc.slice(i, i + CHUNK);
    const ph = slice.map(() => "?").join(",");
    const { results } = await env.DB_CACHE
      .prepare(`SELECT id FROM merchant_intelligence WHERE id IN (${ph})`)
      .bind(...slice.map((s) => s.id))
      .all<{ id: string }>();
    for (const r of results ?? []) existing.add(r.id);
  }

  // Insert placeholders for the missing ones. ensurePlaceholder is
  // INSERT OR IGNORE so concurrent backfills are safe; bounded
  // concurrency to avoid blowing through Workers' subrequest budget.
  const toInsert = idsForDesc.filter((p) => !existing.has(p.id));
  const CONCURRENCY = 10;
  let inserted = 0;
  for (let i = 0; i < toInsert.length; i += CONCURRENCY) {
    const slice = toInsert.slice(i, i + CONCURRENCY);
    await Promise.all(slice.map((p) => ensurePlaceholder(p.desc, env)));
    inserted += slice.length;
  }

  return NextResponse.json({
    ok: true,
    scanned_rows:     totalRows,
    unique_merchants: idsForDesc.length,
    already_cached:   existing.size,
    placeholders_inserted: inserted,
    enrich_enabled:   env.PLAID_ENRICH_ENABLED === "true",
    drain_rate_per_day: 250,
    estimated_days_to_complete: Math.ceil(inserted / 250),
  });
}
