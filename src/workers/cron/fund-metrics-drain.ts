/**
 * Fund-metrics drain cron — drains `fund_metrics` rows in 'pending'
 * status by calling Financial Modeling Prep and writing back the
 * quote + 10y CAGR/stdev fields. Scheduled inside the daily-cron
 * dispatcher.
 *
 * Budget: FMP free tier is 250 calls/day. Each symbol = 2 calls
 * (/quote + /historical-price-full), so 120 symbols/day fits the
 * free tier with 10-call headroom for on-demand UI calls.
 *
 * Stale-refresh pass: any 'ok' row older than 7 days is flipped back
 * to 'pending' at priority=9 (lowest). At ~410 symbols/wk steady-state
 * this still fits the daily budget once the cold backfill is complete.
 *
 * No-op when FMP_API_KEY is unset — placeholder rows just stay in
 * 'disabled' status. Flipping the key on flips this cron live.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { fetchSymbolMetrics } from "@/lib/funds/fmp";
import type { CompoundEnv } from "@/lib/db/env";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.fund-metrics-drain" });

const DAILY_SYMBOL_BUDGET = 120;    // 2 calls each = 240/day, free tier 250
const REFRESH_AGE_DAYS    = 7;

interface PendingRow {
  symbol: string;
}

export async function runFundMetricsDrainCron(env: CompoundEnv): Promise<void> {
  if (!env.FMP_API_KEY) return;
  const cache: D1Database = env.DB_CACHE;

  // 1. Mark stale 'ok' rows pending so they re-fetch.
  await cache
    .prepare(
      `UPDATE fund_metrics
         SET fetch_status = 'pending', priority = 9
       WHERE fetch_status = 'ok'
         AND last_refreshed_at < datetime('now', ?)`,
    )
    .bind(`-${REFRESH_AGE_DAYS} days`)
    .run()
    .catch((err) => log.warn("refresh_pending_update_failed", { err }));

  // 2. Pull next batch — priority asc (1 = user-requested wins),
  //    then oldest-first within the same priority.
  const { results } = await cache
    .prepare(
      `SELECT symbol FROM fund_metrics
       WHERE fetch_status = 'pending'
       ORDER BY priority ASC, first_seen_at ASC
       LIMIT ?`,
    )
    .bind(DAILY_SYMBOL_BUDGET)
    .all<PendingRow>();
  const rows = results ?? [];
  if (rows.length === 0) return;

  let okCount = 0, failCount = 0, rateLimitHit = false;

  for (const r of rows) {
    if (rateLimitHit) break;       // stop the run if FMP told us 429
    const result = await fetchSymbolMetrics(r.symbol, env);

    const auditId = crypto.randomUUID();
    if (result.status === "rate_limited") {
      rateLimitHit = true;
      await cache.batch([
        cache
          .prepare(
            `INSERT INTO fund_metrics_audit (id, symbol, endpoint, outcome, error, latency_ms)
             VALUES (?, ?, 'quote', 'rate_limited', ?, ?)`,
          )
          .bind(auditId, r.symbol, result.error ?? null, result.latencyMs),
      ]);
      break;
    }

    if (result.status === "ok" && result.metrics) {
      okCount++;
      const m = result.metrics;
      await cache.batch([
        cache
          .prepare(
            `UPDATE fund_metrics SET
               name = COALESCE(?, name),
               asset_type = COALESCE(?, asset_type),
               exchange = COALESCE(?, exchange),
               latest_price_cents = ?,
               cagr_10y_bps = ?,
               stdev_10y_bps = ?,
               fetch_status = 'ok',
               fetch_error = NULL,
               last_refreshed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE symbol = ?`,
          )
          .bind(
            m.name ?? null,
            m.assetType ?? null,
            m.exchange ?? null,
            m.latestPriceCents ?? null,
            m.cagr10yBps ?? null,
            m.stdev10yBps ?? null,
            r.symbol,
          ),
        cache
          .prepare(
            `INSERT INTO fund_metrics_audit (id, symbol, endpoint, outcome, latency_ms)
             VALUES (?, ?, 'quote', 'ok', ?)`,
          )
          .bind(auditId, r.symbol, result.latencyMs),
      ]);
    } else {
      failCount++;
      await cache.batch([
        cache
          .prepare(
            `UPDATE fund_metrics SET
               fetch_status = 'failed',
               fetch_error = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE symbol = ?`,
          )
          .bind(result.error ?? "unknown", r.symbol),
        cache
          .prepare(
            `INSERT INTO fund_metrics_audit (id, symbol, endpoint, outcome, error, latency_ms)
             VALUES (?, ?, 'quote', 'failed', ?, ?)`,
          )
          .bind(auditId, r.symbol, result.error ?? null, result.latencyMs),
      ]);
    }
  }

  log.info("drain_summary", {
    ok: okCount,
    fail: failCount,
    rateLimited: rateLimitHit,
    attempted: rows.length,
  });
}
