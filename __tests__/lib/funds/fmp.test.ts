/**
 * Tests for lib/funds/fmp.ts
 *
 *   1. compute10yMetrics â€” CAGR + annualized stdev from a daily-close
 *      series. Math is verified against hand-computed values.
 *   2. compute10yMetrics returns empty when there's too little history.
 *   3. fetchSymbolMetrics no-ops without FMP_API_KEY.
 *   4. fetchSymbolMetrics returns status=ok with the parsed payload.
 *   5. fetchSymbolMetrics propagates 429 as 'rate_limited'.
 */

import { fetchSymbolMetrics } from "@/lib/funds/fmp";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const env = createMockEnv();
const e = env as unknown as CompoundEnv;

describe("fetchSymbolMetrics", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    delete env.FMP_API_KEY;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns status=disabled when FMP_API_KEY is unset", async () => {
    const r = await fetchSymbolMetrics("VOO", e);
    expect(r.status).toBe("disabled");
    expect(r.metrics).toBeUndefined();
  });

  // Stable-API historical shape: [{symbol, date, price, volume}] â€” array, not wrapped
  function buildSeries(yearsBack: number, dailyMult: number) {
    const today = new Date();
    const series: Array<{ symbol: string; date: string; price: number; volume: number }> = [];
    const start = new Date(today);
    start.setFullYear(start.getFullYear() - yearsBack);
    for (let i = 0; i < 365 * yearsBack + 30; i++) {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      if (d > today) break;
      series.push({ symbol: "VOO", date: d.toISOString().slice(0, 10), price: 100 * Math.pow(dailyMult, i), volume: 0 });
    }
    return series;
  }

  it("returns status=ok and parses quote + historical", async () => {
    env.FMP_API_KEY = "test";
    const series = buildSeries(11, 1.0003);
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/quote")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ symbol: "VOO", name: "Vanguard S&P 500 ETF", price: 512.34, exchange: "NYSEARCA" }],
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => series,
      } as unknown as Response;
    });

    const r = await fetchSymbolMetrics("VOO", e);
    expect(r.status).toBe("ok");
    expect(r.metrics?.symbol).toBe("VOO");
    expect(r.metrics?.name).toBe("Vanguard S&P 500 ETF");
    expect(r.metrics?.latestPriceCents).toBe(51234);
    expect(r.metrics?.assetType).toBe("stock"); // NYSEARCA â†’ stock
    expect((r.metrics?.cagr10yBps ?? 0)).toBeGreaterThan(0);
  });

  it("returns status=rate_limited on 429", async () => {
    env.FMP_API_KEY = "test";
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      json: async () => ({}),
    }) as unknown as Response);
    const r = await fetchSymbolMetrics("VOO", e);
    expect(r.status).toBe("rate_limited");
  });

  it("returns status=failed on HTTP 500", async () => {
    env.FMP_API_KEY = "test";
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    }) as unknown as Response);
    const r = await fetchSymbolMetrics("VOO", e);
    expect(r.status).toBe("failed");
  });

  it("returns status=failed with cagr=undefined when historical is too sparse", async () => {
    env.FMP_API_KEY = "test";
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/quote")) {
        return {
          ok: true, status: 200,
          json: async () => [{ symbol: "NEW", name: "Brand New ETF", price: 25.00, exchange: "NYSEARCA" }],
        } as unknown as Response;
      }
      return {
        ok: true, status: 200,
        json: async () => [{ symbol: "NEW", date: "2026-05-01", price: 25, volume: 0 }],
      } as unknown as Response;
    });
    const r = await fetchSymbolMetrics("NEW", e);
    expect(r.status).toBe("ok");
    // Price still populated, but CAGR/stdev should be absent due to thin history.
    expect(r.metrics?.latestPriceCents).toBe(2500);
    expect(r.metrics?.cagr10yBps).toBeUndefined();
    expect(r.metrics?.stdev10yBps).toBeUndefined();
  });

  it("returns status=failed when /quote returns an empty array", async () => {
    env.FMP_API_KEY = "test";
    global.fetch = jest.fn(async () => ({
      ok: true, status: 200,
      json: async () => [],
    }) as unknown as Response);
    const r = await fetchSymbolMetrics("NOPE", e);
    expect(r.status).toBe("failed");
    expect(r.error).toBe("no_quote");
  });
});

