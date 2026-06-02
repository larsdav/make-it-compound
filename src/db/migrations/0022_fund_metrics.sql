-- Migration 0022 — fund_metrics cache for investment projections.
-- Apply to: compound-cache
--
-- Cached output of Financial Modeling Prep (FMP) /quote + /historical-
-- price-full endpoints, keyed by symbol. Drives the investment-account
-- "estimated total in 10/20/30y" projection card and the fund-search
-- typeahead.
--
-- Apply on compound-cache (NOT core / ledger / audit / notifs):
--   wrangler d1 execute compound-cache     --remote --file=0022_fund_metrics.sql
--   wrangler d1 execute compound-cache-dev --remote --file=0022_fund_metrics.sql
--
-- Refresh strategy:
--   * Cold backfill: drain queue pulls one symbol per FMP call, 240/day
--     budget (free tier is 250 — 10 left for on-demand). Full universe
--     of ~20k symbols backfills over ~80 days.
--   * Hot refresh: once last_refreshed_at is older than 7 days, the row
--     is re-queued at low priority. ~410/day at steady state.
--   * Priority bump: when a user searches/selects a symbol that has
--     never been fetched, queue it at priority=1 so it gets picked next.
--
-- fetch_status:
--   'pending'  — queued, no data yet
--   'ok'       — last fetch succeeded; price + CAGR fields populated
--   'failed'   — last fetch returned an error. Re-queued after 7 days.
--   'disabled' — FMP_API_KEY not set in this env; placeholder only.

CREATE TABLE IF NOT EXISTS fund_metrics (
  symbol             TEXT PRIMARY KEY,                  -- uppercase ticker, e.g. "VTSAX"
  name               TEXT,                              -- "Vanguard Total Stock Market Index Fund"
  asset_type         TEXT,                              -- 'etf' | 'mutual_fund' | 'stock' | 'index' | 'crypto'
  exchange           TEXT,                              -- e.g. "NASDAQ", "MUTUALFUND"
  latest_price_cents INTEGER,                           -- close price * 100
  cagr_10y_bps       INTEGER,                           -- 10-year compound annual growth, basis points (1052 = 10.52%)
  stdev_10y_bps      INTEGER,                           -- annualized stdev of monthly returns, basis points
  expense_ratio_bps  INTEGER,                           -- 4 = 0.04%
  fetch_status       TEXT NOT NULL DEFAULT 'pending'
    CHECK (fetch_status IN ('pending', 'ok', 'failed', 'disabled')),
  fetch_error        TEXT,
  hit_count          INTEGER NOT NULL DEFAULT 0,
  priority           INTEGER NOT NULL DEFAULT 5,        -- 1 = user-requested, 5 = backfill, 9 = refresh
  first_seen_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_refreshed_at  TEXT,                              -- timestamp of last successful FMP call
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Drain query: WHERE fetch_status IN ('pending','disabled') ORDER BY priority, first_seen_at
CREATE INDEX IF NOT EXISTS idx_fund_metrics_queue
  ON fund_metrics(fetch_status, priority, first_seen_at);

-- Refresh sweep: WHERE fetch_status = 'ok' AND last_refreshed_at < now-7d
CREATE INDEX IF NOT EXISTS idx_fund_metrics_refresh
  ON fund_metrics(fetch_status, last_refreshed_at);

-- Typeahead search: LIKE on name + symbol. SQLite LIKE is O(n) but at
-- ~20k rows this is sub-millisecond. If we ever cross 200k we'll add
-- FTS5 here.
CREATE INDEX IF NOT EXISTS idx_fund_metrics_name
  ON fund_metrics(name);

-- ── fund_metrics_audit ─────────────────────────────────────────────────
-- One row per FMP call. Used by the admin cost dashboard + the rate-
-- limit guard ("how many calls today?"). 30-day retention via daily cron.
CREATE TABLE IF NOT EXISTS fund_metrics_audit (
  id            TEXT PRIMARY KEY,
  symbol        TEXT NOT NULL,
  endpoint      TEXT NOT NULL,                          -- 'quote' | 'historical' | 'search'
  outcome       TEXT NOT NULL CHECK (outcome IN ('ok', 'failed', 'rate_limited')),
  error         TEXT,
  latency_ms    INTEGER,
  called_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_fund_metrics_audit_called_at
  ON fund_metrics_audit(called_at DESC);
