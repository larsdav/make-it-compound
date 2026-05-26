/**
 * Market-data client.
 *
 * Primary: Yahoo Finance public JSON endpoints (free, no key, covers
 * stocks + ETFs + mutual funds). Yahoo doesn't publish a "supported"
 * contract, but the query2 endpoints have been stable for ~15 years
 * and every consumer money app (Personal Capital, Monarch, Copilot
 * for search) uses them.
 *
 * Fallback: FMP `/stable/profile` (which IS on the free tier as of
 * 2025-11) for symbol metadata when Yahoo fails or returns nothing.
 * The fallback only restores name + asset type — CAGR/stdev need real
 * historical data which the FMP free tier no longer provides.
 *
 * Module is named "fmp.ts" for git-history continuity. Type names
 * preserve `Fmp*` prefixes so callers don't churn.
 */

import type { CompoundEnv } from "@/lib/db/env";

const YF_QUOTE_BASE  = "https://query2.finance.yahoo.com/v7/finance/quote";
// Use query2 for chart too — query1 occasionally 401s from Cloudflare
// Worker outbound IPs while query2 stays reachable.
const YF_CHART_BASE  = "https://query2.finance.yahoo.com/v8/finance/chart";
const YF_SEARCH_BASE = "https://query2.finance.yahoo.com/v1/finance/search";
const FMP_BASE       = "https://financialmodelingprep.com/stable";
// Tiingo historical fallback. Works from CF Workers (no User-Agent gate,
// no IP filtering), covers stocks + ETFs + mutual funds (FXAIX, FZROX,
// etc.). Free tier: 50 req/hr, 500 unique symbols/month — easily fits.
const TIINGO_BASE    = "https://api.tiingo.com/tiingo/daily";

// Yahoo blocks requests without a browser-like User-Agent. We claim a
// generic desktop Chrome string. Any UA works; the absence of one is
// the actual gate.
const YF_HEADERS: HeadersInit = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept": "application/json",
};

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
 * One-symbol fetch. Hits Yahoo quote + chart for price + 10y CAGR/stdev.
 * On Yahoo failure (404 / 401 / parse error) falls back to FMP profile
 * for at least the name + type so the holding row stays informative.
 *
 * Returns `disabled` only if BOTH providers are unreachable AND we have
 * no FMP key for fallback. The drain cron / inline-fetch path treats
 * `disabled` as "leave it pending, retry tomorrow."
 */
export async function fetchSymbolMetrics(
  symbol: string,
  env: CompoundEnv,
): Promise<FmpFetchResult> {
  const t0  = Date.now();
  const sym = symbol.toUpperCase().trim();
  if (!sym) return { status: "failed", latencyMs: 0, error: "empty_symbol" };

  // ── Yahoo primary path ──────────────────────────────────────────────
  try {
    const [quoteRes, chartRes] = await Promise.all([
      fetch(`${YF_QUOTE_BASE}?symbols=${encodeURIComponent(sym)}`, { headers: YF_HEADERS }),
      fetch(`${YF_CHART_BASE}/${encodeURIComponent(sym)}?range=10y&interval=1d`, { headers: YF_HEADERS }),
    ]);

    if (quoteRes.status === 429 || chartRes.status === 429) {
      return { status: "rate_limited", latencyMs: Date.now() - t0, error: "yahoo_429" };
    }

    // 401 from Yahoo = consent-required (EU) or temporary block. Fall through to FMP.
    const quoteOk = quoteRes.ok;
    const chartOk = chartRes.ok;
    let yahooMetrics: FmpSymbolMetrics | null = null;

    if (quoteOk) {
      const quoteJson = (await quoteRes.json().catch(() => null)) as YahooQuoteResponse | null;
      const result = quoteJson?.quoteResponse?.result?.[0];
      if (result) {
        let series: Array<{ date: string; close: number }> = [];
        if (chartOk) {
          const chartJson = (await chartRes.json().catch(() => null)) as YahooChartResponse | null;
          const chart = chartJson?.chart?.result?.[0];
          const timestamps = chart?.timestamp ?? [];
          const closes     = chart?.indicators?.quote?.[0]?.close ?? [];
          for (let i = 0; i < timestamps.length; i++) {
            const ts = timestamps[i];
            const close = closes[i];
            if (typeof ts === "number" && typeof close === "number" && close > 0) {
              series.push({
                date: new Date(ts * 1000).toISOString().slice(0, 10),
                close,
              });
            }
          }
        } else {
          console.warn(`[funds] yahoo chart non-ok for ${sym}: ${chartRes.status}`);
        }
        // Yahoo /chart sometimes 401s for serverless platforms. Fall back
        // to Tiingo for the historical series when we have a key.
        if (series.length < 24 && env.TIINGO_API_KEY) {
          series = await fetchTiingoHistory(sym, env.TIINGO_API_KEY);
        }
        const { cagrBps, stdevBps } = compute10yMetrics(series);
        yahooMetrics = {
          symbol:           sym,
          name:             result.longName ?? result.shortName ?? undefined,
          assetType:        mapYahooQuoteType(result.quoteType),
          exchange:         result.exchange ?? undefined,
          latestPriceCents: typeof result.regularMarketPrice === "number"
            ? Math.round(result.regularMarketPrice * 100)
            : undefined,
          cagr10yBps:       cagrBps,
          stdev10yBps:      stdevBps,
        };
      }
    }

    if (yahooMetrics && yahooMetrics.latestPriceCents != null) {
      return { status: "ok", latencyMs: Date.now() - t0, metrics: yahooMetrics };
    }
    // else fall through to FMP fallback below
  } catch {
    // Yahoo threw — also fall through
  }

  // ── FMP /stable/profile fallback ────────────────────────────────────
  // Free tier endpoint. Only gives us name + price + exchange — no
  // historical → no CAGR. Better than nothing for the UI.
  if (env.FMP_API_KEY) {
    try {
      const res = await fetch(
        `${FMP_BASE}/profile?symbol=${encodeURIComponent(sym)}&apikey=${env.FMP_API_KEY}`,
      );
      if (res.status === 429) {
        return { status: "rate_limited", latencyMs: Date.now() - t0, error: "fmp_429" };
      }
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as FmpProfile[] | null;
        const p = json?.[0];
        if (p) {
          return {
            status:    "ok",
            latencyMs: Date.now() - t0,
            metrics: {
              symbol:           sym,
              name:             p.companyName ?? p.symbol,
              assetType:        mapFmpProfileType(p),
              exchange:         p.exchangeShortName ?? p.exchange ?? undefined,
              latestPriceCents: typeof p.price === "number" ? Math.round(p.price * 100) : undefined,
              // No CAGR — fallback path doesn't have history. Cron will
              // retry the Yahoo path tomorrow.
            },
          };
        }
      }
    } catch {
      // FMP threw too — fall through to failed
    }
  }

  return {
    status:    "failed",
    latencyMs: Date.now() - t0,
    error:     "yahoo_and_fmp_unavailable",
  };
}

/**
 * Symbol search for the typeahead. Yahoo is the only free option that
 * covers stocks + ETFs + mutual funds in one call.
 */
export async function searchSymbols(
  query: string,
  _env: CompoundEnv,
  limit = 10,
): Promise<FmpSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  try {
    const res = await fetch(
      `${YF_SEARCH_BASE}?q=${encodeURIComponent(q)}&quotesCount=${limit}&newsCount=0`,
      { headers: YF_HEADERS },
    );
    if (!res.ok) return [];
    const json = (await res.json().catch(() => null)) as YahooSearchResponse | null;
    const hits = json?.quotes ?? [];
    return hits
      .filter((h) => !!h.symbol)
      .slice(0, limit)
      .map((h) => ({
        symbol:   h.symbol,
        name:     h.longname ?? h.shortname ?? h.symbol,
        exchange: h.exchange ?? undefined,
        type:     mapYahooQuoteType(h.quoteType),
      }));
  } catch {
    return [];
  }
}

/**
 * Tiingo historical EOD prices. Returns up to 10y of daily closes.
 * Auth: Authorization: Token <key>. Endpoint:
 *   GET /tiingo/daily/<sym>/prices?startDate=YYYY-MM-DD
 * Response: [{date, close, high, low, open, volume, ...}, ...]
 */
async function fetchTiingoHistory(
  symbol: string,
  apiKey: string,
): Promise<Array<{ date: string; close: number }>> {
  const start = new Date();
  start.setFullYear(start.getFullYear() - 10);
  const startDate = start.toISOString().slice(0, 10);
  try {
    const res = await fetch(
      `${TIINGO_BASE}/${encodeURIComponent(symbol.toLowerCase())}/prices?startDate=${startDate}`,
      {
        headers: {
          "Authorization": `Token ${apiKey}`,
          "Accept": "application/json",
        },
      },
    );
    if (!res.ok) {
      console.warn(`[funds] tiingo non-ok for ${symbol}: ${res.status}`);
      return [];
    }
    const json = (await res.json().catch(() => null)) as Array<{ date: string; close: number }> | null;
    if (!Array.isArray(json)) return [];
    return json
      .filter((r) => typeof r.close === "number" && r.close > 0 && typeof r.date === "string")
      .map((r) => ({ date: r.date.slice(0, 10), close: r.close }));
  } catch {
    return [];
  }
}

/** Exported for unit testing. */
export function compute10yMetrics(series: Array<{ date: string; close: number }>): {
  cagrBps?: number;
  stdevBps?: number;
} {
  if (series.length < 24) return {};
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

  const monthly = new Map<string, number>();
  for (const p of last10y) monthly.set(p.date.slice(0, 7), p.close);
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
  const annualStdev  = monthlyStdev * Math.sqrt(12);
  return { cagrBps, stdevBps: Math.round(annualStdev * 10_000) };
}

function mapYahooQuoteType(qt?: string | null): string | undefined {
  if (!qt) return undefined;
  switch (qt.toUpperCase()) {
    case "EQUITY":     return "stock";
    case "ETF":        return "etf";
    case "MUTUALFUND": return "mutual_fund";
    case "INDEX":      return "index";
    case "CRYPTOCURRENCY": return "crypto";
    default:           return qt.toLowerCase();
  }
}

function mapFmpProfileType(p: FmpProfile): string | undefined {
  if (p.isEtf)         return "etf";
  if (p.isFund)        return "mutual_fund";
  if (p.exchangeShortName === "NYSEARCA") return "etf";
  if (p.exchangeShortName === "MUTUALFUND" || p.exchange === "MUTUALFUND") return "mutual_fund";
  return "stock";
}

// ── Yahoo response shapes (subset) ──────────────────────────────────────
interface YahooQuoteResponse {
  quoteResponse?: { result?: YahooQuoteResult[] };
}
interface YahooQuoteResult {
  symbol:              string;
  longName?:           string;
  shortName?:          string;
  quoteType?:          string;
  exchange?:           string;
  regularMarketPrice?: number;
}
interface YahooChartResponse {
  chart?: { result?: YahooChartResult[] };
}
interface YahooChartResult {
  timestamp?: number[];
  indicators?: { quote?: Array<{ close?: Array<number | null> }> };
}
interface YahooSearchResponse {
  quotes?: YahooSearchHit[];
}
interface YahooSearchHit {
  symbol:     string;
  longname?:  string;
  shortname?: string;
  quoteType?: string;
  exchange?:  string;
}

// ── FMP profile fallback shape ──────────────────────────────────────────
interface FmpProfile {
  symbol:             string;
  companyName?:       string;
  price?:             number;
  exchange?:          string;
  exchangeShortName?: string;
  isEtf?:             boolean;
  isFund?:            boolean;
}
