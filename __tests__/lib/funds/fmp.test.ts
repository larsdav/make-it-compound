/**
 * Tests for lib/funds/fmp.ts (Yahoo-primary, FMP-fallback market-data client).
 *
 *   1. fetchSymbolMetrics returns ok + parsed metrics from Yahoo quote + chart.
 *   2. Yahoo 429 surfaces as rate_limited (no FMP fallback in this case).
 *   3. Yahoo failure with no FMP key returns failed.
 *   4. Yahoo failure WITH FMP key falls through to /stable/profile and
 *      returns ok with no CAGR.
 *   5. Thin Yahoo history → ok with price but no CAGR.
 *   6. searchSymbols parses Yahoo /v1/finance/search response.
 */

import { fetchSymbolMetrics, searchSymbols } from "@/lib/funds/fmp";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const env = createMockEnv();
const e = env as unknown as CompoundEnv;

const originalFetch = global.fetch;

beforeEach(() => {
  delete env.FMP_API_KEY;
});

afterEach(() => {
  global.fetch = originalFetch;
});

function tenYearChart() {
  const today = new Date();
  const timestamps: number[] = [];
  const closes: number[] = [];
  const start = new Date(today);
  start.setFullYear(start.getFullYear() - 11);
  // ~daily points; growth 10% annualised
  for (let i = 0; i < 365 * 11; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    if (d > today) break;
    timestamps.push(Math.floor(d.getTime() / 1000));
    closes.push(100 * Math.pow(1.0003, i));
  }
  return { timestamps, closes };
}

describe("fetchSymbolMetrics — Yahoo happy path", () => {
  it("parses Yahoo quote + chart into ok+metrics", async () => {
    const { timestamps, closes } = tenYearChart();
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/v7/finance/quote")) {
        return {
          ok: true, status: 200,
          json: async () => ({
            quoteResponse: {
              result: [{
                symbol: "FXAIX",
                longName: "Fidelity 500 Index Fund",
                quoteType: "MUTUALFUND",
                exchange: "NAS",
                regularMarketPrice: 200.12,
              }],
            },
          }),
        } as unknown as Response;
      }
      if (url.includes("/v8/finance/chart")) {
        return {
          ok: true, status: 200,
          json: async () => ({
            chart: {
              result: [{ timestamp: timestamps, indicators: { quote: [{ close: closes }] } }],
            },
          }),
        } as unknown as Response;
      }
      throw new Error("unexpected url " + url);
    });

    const r = await fetchSymbolMetrics("fxaix", e);
    expect(r.status).toBe("ok");
    expect(r.metrics?.symbol).toBe("FXAIX");
    expect(r.metrics?.name).toBe("Fidelity 500 Index Fund");
    expect(r.metrics?.assetType).toBe("mutual_fund");
    expect(r.metrics?.latestPriceCents).toBe(20012);
    expect((r.metrics?.cagr10yBps ?? 0)).toBeGreaterThan(0);
  });

  it("returns ok+price even when chart is missing (no CAGR)", async () => {
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/v7/finance/quote")) {
        return {
          ok: true, status: 200,
          json: async () => ({
            quoteResponse: { result: [{ symbol: "NEW", longName: "Brand New ETF", quoteType: "ETF", exchange: "NYSEARCA", regularMarketPrice: 50.00 }] },
          }),
        } as unknown as Response;
      }
      // Chart fails
      return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
    });

    const r = await fetchSymbolMetrics("NEW", e);
    expect(r.status).toBe("ok");
    expect(r.metrics?.latestPriceCents).toBe(5000);
    expect(r.metrics?.cagr10yBps).toBeUndefined();
  });
});

describe("fetchSymbolMetrics — error paths", () => {
  it("returns rate_limited on Yahoo 429", async () => {
    global.fetch = jest.fn(async () => ({
      ok: false, status: 429, json: async () => ({}),
    }) as unknown as Response);
    const r = await fetchSymbolMetrics("VOO", e);
    expect(r.status).toBe("rate_limited");
  });

  it("returns failed when Yahoo is empty and no FMP key", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ quoteResponse: { result: [] } }),
    }) as unknown as Response);
    const r = await fetchSymbolMetrics("VOO", e);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("yahoo_and_fmp_unavailable");
  });

  it("falls back to FMP /stable/profile when Yahoo empty and FMP key set", async () => {
    env.FMP_API_KEY = "test-key";
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("yahoo.com")) {
        return {
          ok: true, status: 200,
          json: async () => ({ quoteResponse: { result: [] } }),
        } as unknown as Response;
      }
      if (url.includes("/stable/profile")) {
        return {
          ok: true, status: 200,
          json: async () => [{
            symbol: "FXAIX",
            companyName: "Fidelity 500 Index Fund",
            price: 200.12,
            exchangeShortName: "NAS",
            isFund: true,
          }],
        } as unknown as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    });

    const r = await fetchSymbolMetrics("FXAIX", e);
    expect(r.status).toBe("ok");
    expect(r.metrics?.name).toBe("Fidelity 500 Index Fund");
    expect(r.metrics?.latestPriceCents).toBe(20012);
    expect(r.metrics?.assetType).toBe("mutual_fund");
    // No CAGR from the fallback path
    expect(r.metrics?.cagr10yBps).toBeUndefined();
  });
});

describe("Tiingo historical fallback", () => {
  it("falls back to Tiingo when Yahoo chart returns empty but TIINGO_API_KEY is set", async () => {
    env.TIINGO_API_KEY = "tiingo-test";
    // Build 11y of synthetic daily closes for Tiingo response
    const today = new Date();
    const start = new Date(today);
    start.setFullYear(start.getFullYear() - 11);
    const tiingoSeries: Array<{ date: string; close: number }> = [];
    for (let i = 0; i < 365 * 11; i++) {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      if (d > today) break;
      tiingoSeries.push({ date: d.toISOString().slice(0, 10), close: 100 * Math.pow(1.0003, i) });
    }

    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("query2.finance.yahoo.com/v7/finance/quote")) {
        return {
          ok: true, status: 200,
          json: async () => ({
            quoteResponse: { result: [{ symbol: "FXAIX", longName: "Fidelity 500 Index Fund", quoteType: "MUTUALFUND", exchange: "NAS", regularMarketPrice: 260.0 }] },
          }),
        } as unknown as Response;
      }
      if (url.includes("query2.finance.yahoo.com/v8/finance/chart")) {
        // Yahoo chart returns empty results — triggers the Tiingo fallback
        return {
          ok: true, status: 200,
          json: async () => ({ chart: { result: [{ timestamp: [], indicators: { quote: [{ close: [] }] } }] } }),
        } as unknown as Response;
      }
      if (url.includes("api.tiingo.com")) {
        return {
          ok: true, status: 200,
          json: async () => tiingoSeries,
        } as unknown as Response;
      }
      throw new Error("unexpected url " + url);
    });

    const r = await fetchSymbolMetrics("FXAIX", e);
    expect(r.status).toBe("ok");
    expect(r.metrics?.latestPriceCents).toBe(26000);
    // CAGR should be populated from Tiingo's series even though Yahoo chart was empty
    expect((r.metrics?.cagr10yBps ?? 0)).toBeGreaterThan(0);
  });

  it("does NOT call Tiingo when TIINGO_API_KEY is unset", async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("query2.finance.yahoo.com/v7/finance/quote")) {
        return {
          ok: true, status: 200,
          json: async () => ({
            quoteResponse: { result: [{ symbol: "FXAIX", longName: "X", quoteType: "MUTUALFUND", exchange: "NAS", regularMarketPrice: 260.0 }] },
          }),
        } as unknown as Response;
      }
      return {
        ok: true, status: 200,
        json: async () => ({ chart: { result: [{ timestamp: [], indicators: { quote: [{ close: [] }] } }] } }),
      } as unknown as Response;
    });

    await fetchSymbolMetrics("FXAIX", e);
    expect(calls.some((u) => u.includes("api.tiingo.com"))).toBe(false);
  });
});

describe("searchSymbols", () => {
  it("parses Yahoo search response", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({
        quotes: [
          { symbol: "FXAIX", longname: "Fidelity 500 Index Fund", quoteType: "MUTUALFUND", exchange: "NAS" },
          { symbol: "FXBAX", shortname: "Fidelity Total Bond", quoteType: "MUTUALFUND", exchange: "NAS" },
        ],
      }),
    }) as unknown as Response);

    const r = await searchSymbols("fxaix", e, 5);
    expect(r).toHaveLength(2);
    expect(r[0]).toEqual({
      symbol: "FXAIX",
      name: "Fidelity 500 Index Fund",
      exchange: "NAS",
      type: "mutual_fund",
    });
  });

  it("returns empty array on empty query", async () => {
    const r = await searchSymbols("  ", e, 5);
    expect(r).toEqual([]);
  });

  it("returns empty array on Yahoo 401", async () => {
    global.fetch = jest.fn(async () => ({
      ok: false, status: 401, json: async () => ({}),
    }) as unknown as Response);
    const r = await searchSymbols("voo", e, 5);
    expect(r).toEqual([]);
  });
});
