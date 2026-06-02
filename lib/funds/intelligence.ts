/**
 * Fund metrics cache layer.
 *
 * Sits in front of FMP. UI calls `lookupSymbol` for projection cards;
 * misses + stale rows enqueue at high/low priority for the drain cron.
 * Search hits from FMP /search are persisted as pending rows so the
 * next drain cron pulls their full metrics.
 */

import type { CompoundEnv } from "@/lib/db/env";

export interface FundMetricsRow {
  symbol:           string;
  name:             string | null;
  assetType:        string | null;
  exchange:         string | null;
  latestPriceCents: number | null;
  cagr10yBps:       number | null;
  stdev10yBps:      number | null;
  expenseRatioBps:  number | null;
  fetchStatus:      "pending" | "ok" | "failed" | "disabled";
  lastRefreshedAt:  string | null;
}

type Row = {
  symbol:              string;
  name:                string | null;
  asset_type:          string | null;
  exchange:            string | null;
  latest_price_cents:  number | null;
  cagr_10y_bps:        number | null;
  stdev_10y_bps:       number | null;
  expense_ratio_bps:   number | null;
  fetch_status:        FundMetricsRow["fetchStatus"];
  last_refreshed_at:   string | null;
};

function rowToRecord(r: Row): FundMetricsRow {
  return {
    symbol:           r.symbol,
    name:             r.name,
    assetType:        r.asset_type,
    exchange:         r.exchange,
    latestPriceCents: r.latest_price_cents,
    cagr10yBps:       r.cagr_10y_bps,
    stdev10yBps:      r.stdev_10y_bps,
    expenseRatioBps:  r.expense_ratio_bps,
    fetchStatus:      r.fetch_status,
    lastRefreshedAt:  r.last_refreshed_at,
  };
}

export async function lookupSymbol(
  symbol: string,
  env: CompoundEnv,
): Promise<FundMetricsRow | null> {
  const sym = symbol.toUpperCase().trim();
  if (!sym) return null;
  const row = await env.DB_CACHE
    .prepare(
      `SELECT symbol, name, asset_type, exchange, latest_price_cents,
              cagr_10y_bps, stdev_10y_bps, expense_ratio_bps,
              fetch_status, last_refreshed_at
       FROM fund_metrics WHERE symbol = ? LIMIT 1`,
    )
    .bind(sym)
    .first<Row>();
  if (!row) return null;

  void env.DB_CACHE
    .prepare("UPDATE fund_metrics SET hit_count = hit_count + 1 WHERE symbol = ?")
    .bind(sym)
    .run()
    .catch(() => undefined);

  return rowToRecord(row);
}

export async function lookupMany(
  symbols: string[],
  env: CompoundEnv,
): Promise<Map<string, FundMetricsRow>> {
  const out = new Map<string, FundMetricsRow>();
  const unique = Array.from(new Set(symbols.map((s) => s.toUpperCase().trim()).filter(Boolean)));
  if (unique.length === 0) return out;
  const ph = unique.map(() => "?").join(",");
  const { results } = await env.DB_CACHE
    .prepare(
      `SELECT symbol, name, asset_type, exchange, latest_price_cents,
              cagr_10y_bps, stdev_10y_bps, expense_ratio_bps,
              fetch_status, last_refreshed_at
       FROM fund_metrics WHERE symbol IN (${ph})`,
    )
    .bind(...unique)
    .all<Row>();
  for (const r of results ?? []) out.set(r.symbol, rowToRecord(r));
  return out;
}

/**
 * Insert a pending placeholder. `priority`: 1 = user-requested
 * (typeahead select), 5 = backfill, 9 = scheduled refresh.
 * Idempotent — UPDATE the priority lower (= higher urgency) if a higher-
 * priority request arrives for an already-queued symbol.
 */
export async function ensurePlaceholder(
  symbol: string,
  env: CompoundEnv,
  opts: { name?: string; assetType?: string; exchange?: string; priority?: number } = {},
): Promise<void> {
  const sym = symbol.toUpperCase().trim();
  if (!sym) return;
  const priority = opts.priority ?? 5;
  const initialStatus = env.FMP_API_KEY ? "pending" : "disabled";

  // Insert if absent.
  await env.DB_CACHE
    .prepare(
      `INSERT OR IGNORE INTO fund_metrics
         (symbol, name, asset_type, exchange, fetch_status, priority)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      sym,
      opts.name ?? null,
      opts.assetType ?? null,
      opts.exchange ?? null,
      initialStatus,
      priority,
    )
    .run()
    .catch(() => undefined);

  // If a user just requested this symbol explicitly, bump priority on
  // an existing pending/disabled row so it jumps the queue.
  if (priority < 5) {
    await env.DB_CACHE
      .prepare(
        `UPDATE fund_metrics
           SET priority = MIN(priority, ?)
         WHERE symbol = ? AND fetch_status IN ('pending', 'disabled')`,
      )
      .bind(priority, sym)
      .run()
      .catch(() => undefined);
  }
}

/**
 * Search the cache by symbol or name prefix. Falls back to empty —
 * the route layer is responsible for hitting FMP /search when the
 * cache is cold.
 */
export async function searchCachedSymbols(
  query: string,
  env: CompoundEnv,
  limit = 10,
): Promise<FundMetricsRow[]> {
  const q = query.trim();
  if (!q) return [];
  const like = `${q.toUpperCase()}%`;
  const nameLike = `%${q}%`;
  const { results } = await env.DB_CACHE
    .prepare(
      `SELECT symbol, name, asset_type, exchange, latest_price_cents,
              cagr_10y_bps, stdev_10y_bps, expense_ratio_bps,
              fetch_status, last_refreshed_at
       FROM fund_metrics
       WHERE symbol LIKE ? OR name LIKE ?
       ORDER BY
         CASE WHEN symbol LIKE ? THEN 0 ELSE 1 END,
         hit_count DESC
       LIMIT ?`,
    )
    .bind(like, nameLike, like, limit)
    .all<Row>();
  return (results ?? []).map(rowToRecord);
}

export interface ProjectionPoint {
  years:        number;
  low_cents:    number;
  expected_cents: number;
  high_cents:   number;
}

/**
 * Pure compounding projection. shares × price × (1 + r)^years for r =
 * cagr (expected), cagr - stdev (low), cagr + stdev (high). Caller picks
 * the year buckets.
 */
export function projectFromMetrics(
  shares: number,
  latestPriceCents: number,
  cagrBps: number,
  stdevBps: number | null,
  years: readonly number[] = [10, 20, 30],
): ProjectionPoint[] {
  const principalCents = shares * latestPriceCents;
  const cagr = cagrBps / 10_000;
  const stdev = (stdevBps ?? 0) / 10_000;
  return years.map((y) => {
    const expected = principalCents * Math.pow(1 + cagr, y);
    const low      = principalCents * Math.pow(1 + Math.max(-0.5, cagr - stdev), y);
    const high     = principalCents * Math.pow(1 + cagr + stdev, y);
    return {
      years:          y,
      low_cents:      Math.round(low),
      expected_cents: Math.round(expected),
      high_cents:     Math.round(high),
    };
  });
}
