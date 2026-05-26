/**
 * Financial Modeling Prep (FMP) API client.
 *
 * Pulls quote + 10y historical close prices for a single symbol, computes
 * trailing CAGR + monthly-return stdev, and returns a flat metric set
 * the fund_metrics cache can persist.
 *
 * Free tier: 250 calls/day. Caller (the drain cron) enforces the
 * budget; this module just makes the calls and reports outcomes.
 *
 * No-ops with `{ status: "disabled" }` when `FMP_API_KEY` is unset, so
 * dev environments without a key still get the cache-read path.
 */

import type { CompoundEnv } from "@/lib/db/env";

// FMP retired /api/v3 on 2025-08-31. Use the "Stable API" at /stable.
// Endpoints + response shapes (light variant for EOD prices):
//   /stable/quote?symbol=AAPL                       → [{symbol, name, price, exchange, ...}]
//   /stable/historical-price-eod/light?symbol=AAPL  → [{symbol, date, price, volume}]
//   /stable/search-symbol?query=AAPL                → [{symbol, name, exchangeFullName, exchange}]
const FMP_BASE = "https://financialmodelingprep.com/stable";

export interface FmpSymbolMetrics {
  symbol:            string;
  name?:             string;
  assetType?:        string;
  exchange?:         string;
  latestPriceCents?: number;
  cagr10yBps?:       number;
  stdev10yBps?:      number;
  expenseRatioBps?:  number;
}

export interface FmpFetchResult {
  status:   "ok" | "failed" | "rate_limited" | "disabled";
  metrics?: FmpSymbolMetrics;
  error?:   string;
  latencyMs: number;
}

export interface FmpSearchHit {
  symbol:    string;
  name:      string;
  exchange?: string;
  type?:     string;
}

/**
 * One-symbol fetch. Hits two endpoints: /quote/<symbol> for live price +
 * name, /historical-price-full/<symbol> for the 10y series.
 */
export async function fetchSymbolMetrics(
  symbol: string,
  env: CompoundEnv,
): Promise<FmpFetchResult> {
  const t0 = Date.now();
  if (!env.FMP_API_KEY) {
    return { status: "disabled", latencyMs: 0 };
  }

  const key = env.FMP_API_KEY;
  const sym = symbol.toUpperCase();

  try {
    const [quoteRes, histRes] = await Promise.all([
      fetch(`${FMP_BASE}/quote?symbol=${encodeURIComponent(sym)}&apikey=${key}`),
      fetch(`${FMP_BASE}/historical-price-eod/light?symbol=${encodeURIComponent(sym)}&apikey=${key}`),
    ]);

    if (quoteRes.status === 429 || histRes.status === 429) {
      return { status: "rate_limited", latencyMs: Date.now() - t0, error: "fmp_429" };
    }
    if (!quoteRes.ok || !histRes.ok) {
      return {
        status: "failed",
        latencyMs: Date.now() - t0,
        error: `quote=${quoteRes.status} hist=${histRes.status}`,
      };
    }

    const quoteJson = (await quoteRes.json().catch(() => null)) as FmpQuote[] | null;
    const histJson  = (await histRes.json().catch(() => null)) as FmpHistoricalLight[] | null;

    const quote = quoteJson?.[0];
    if (!quote) {
      return { status: "failed", latencyMs: Date.now() - t0, error: "no_quote" };
    }

    // /stable/historical-price-eod/light returns {date, price} per entry.
    // Map to the {date, close} shape compute10yMetrics expects.
    const series = (histJson ?? []).map((p) => ({ date: p.date, close: p.price }));
    const { cagrBps, stdevBps } = compute10yMetrics(series);

    return {
      status: "ok",
      latencyMs: Date.now() - t0,
      metrics: {
        symbol:           sym,
        name:             quote.name ?? undefined,
        assetType:        inferAssetType(quote.exchange),
        exchange:         quote.exchange ?? undefined,
        latestPriceCents: typeof quote.price === "number" ? Math.round(quote.price * 100) : undefined,
        cagr10yBps:       cagrBps,
        stdev10yBps:      stdevBps,
      },
    };
  } catch (err) {
    return {
      status: "failed",
      latencyMs: Date.now() - t0,
      error: err instanceof Error ? err.message : "fetch_failed",
    };
  }
}

/**
 * Symbol search for the typeahead. One call per keystroke (debounced
 * client-side). Counts against the daily budget — the route enforces a
 * small per-IP rate limit.
 */
export async function searchSymbols(
  query: string,
  env: CompoundEnv,
  limit = 10,
): Promise<FmpSearchHit[]> {
  if (!env.FMP_API_KEY || query.trim().length < 1) return [];
  const url = `${FMP_BASE}/search-symbol?query=${encodeURIComponent(query)}&limit=${limit}&apikey=${env.FMP_API_KEY}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return [];
    const json = (await res.json().catch(() => [])) as FmpSearchResult[];
    return json.map((r) => ({
      symbol:   r.symbol,
      name:     r.name,
      exchange: r.exchange ?? r.exchangeFullName ?? undefined,
      type:     inferAssetType(r.exchange ?? r.exchangeFullName),
    }));
  } catch {
    return [];
  }
}

/** Exported for unit testing. Computes trailing 10y CAGR + annualized
 *  monthly-return stdev from a date-ordered series of daily closes. */
export function compute10yMetrics(series: Array<{ date: string; close: number }>): {
  cagrBps?: number;
  stdevBps?: number;
} {
  if (series.length < 24) return {};
  // Series comes newest-first. Sort ascending to walk forward in time.
  const sorted = [...series].sort((a, b) => a.date.localeCompare(b.date));
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 10);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const last10y = sorted.filter((p) => p.date >= cutoffStr);
  if (last10y.length < 24) return {};

  const first = last10y[0];
  const last  = last10y[last10y.length - 1];
  if (!first || !last || first.close <= 0) return {};

  const years = (new Date(last.date).getTime() - new Date(first.date).getTime()) / (365.25 * 24 * 3600 * 1000);
  if (years < 1) return {};

  const cagr = Math.pow(last.close / first.close, 1 / years) - 1;
  const cagrBps = Math.round(cagr * 10_000);

  // Monthly returns for stdev. Bucket by YYYY-MM and use the last close
  // in each month. Simple and good enough for the projection band.
  const monthly = new Map<string, number>();
  for (const p of last10y) {
    monthly.set(p.date.slice(0, 7), p.close);
  }
  const closes = [...monthly.values()];
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1]!;
    const curr = closes[i]!;
    if (prev > 0) returns.push((curr - prev) / prev);
  }
  if (returns.length < 12) return { cagrBps };

  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / returns.length;
  const monthlyStdev = Math.sqrt(variance);
  // Annualize: stdev scales by sqrt(12)
  const annualStdev = monthlyStdev * Math.sqrt(12);
  const stdevBps = Math.round(annualStdev * 10_000);

  return { cagrBps, stdevBps };
}

function inferAssetType(exchange?: string | null): string | undefined {
  if (!exchange) return undefined;
  const e = exchange.toUpperCase();
  if (e === "MUTUAL_FUND" || e === "MUTUALFUND" || e.includes("MUTUAL")) return "mutual_fund";
  if (e === "ETF") return "etf";
  if (e === "CRYPTO") return "crypto";
  if (e === "INDEX") return "index";
  if (["NYSE", "NASDAQ", "AMEX", "NYSEARCA", "BATS", "CBOE"].includes(e)) return "stock";
  return undefined;
}

interface FmpQuote {
  symbol:   string;
  name?:    string;
  price?:   number;
  exchange?: string;
}

interface FmpHistoricalLight {
  symbol: string;
  date:   string;
  price:  number;
  volume?: number;
}

interface FmpSearchResult {
  symbol: string;
  name:   string;
  exchange?:          string;
  exchangeFullName?:  string;
}
