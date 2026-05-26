/**
 * Tests for lib/funds/intelligence.ts
 *
 *   1. projectFromMetrics â€” pure compounding math, low/expected/high bands
 *   2. lookupSymbol â€” cache hit + uppercase normalization
 *   3. lookupMany â€” dedupes symbols + maps results by symbol
 *   4. ensurePlaceholder â€” initial status depends on FMP_API_KEY,
 *      priority=1 path bumps an existing row
 *   5. searchCachedSymbols â€” symbol-prefix beats name match in ordering
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

const env = createMockEnv();
// Tests call the real signatures (which take CompoundEnv) but inspect the
// underlying mock objects directly. Cast once at the call site via this helper.
const e = env as unknown as CompoundEnv;

jest.mock("@/lib/cf-context", () => ({
  getEnv: () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  projectFromMetrics,
  lookupSymbol,
  lookupMany,
  ensurePlaceholder,
  searchCachedSymbols,
} from "@/lib/funds/intelligence";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  const stmt = env.DB_CACHE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CACHE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.first.mockResolvedValue(null);
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  delete env.FMP_API_KEY;
});

describe("projectFromMetrics", () => {
  it("compounds principal at expected/low/high rates", () => {
    // 100 shares Ã— $10 = $1,000 = 100,000 cents
    // CAGR 10% (1000 bps), stdev 15% (1500 bps)
    const p = projectFromMetrics(100, 1000, 1000, 1500, [10]);
    expect(p).toHaveLength(1);
    const [y10] = p;
    // Expected: 1000 * 1.10^10 â‰ˆ 2593.74 â†’ 259,374 cents
    expect(y10!.expected_cents).toBe(Math.round(100_000 * Math.pow(1.10, 10)));
    // Low: 1000 * (1.10 - 0.15)^10 = 1000 * 0.95^10 â‰ˆ 598.74
    expect(y10!.low_cents).toBe(Math.round(100_000 * Math.pow(0.95, 10)));
    // High: 1000 * 1.25^10
    expect(y10!.high_cents).toBe(Math.round(100_000 * Math.pow(1.25, 10)));
    expect(y10!.low_cents).toBeLessThan(y10!.expected_cents);
    expect(y10!.expected_cents).toBeLessThan(y10!.high_cents);
  });

  it("handles missing stdev as zero (band collapses to expected)", () => {
    const [p] = projectFromMetrics(50, 200, 800, null, [20]);
    expect(p!.low_cents).toBe(p!.expected_cents);
    expect(p!.high_cents).toBe(p!.expected_cents);
  });

  it("clamps catastrophic-low CAGR so principal can't go below -50% per year", () => {
    // CAGR -10% (negative 1000 bps), stdev 80% (8000 bps) â†’ cagr-stdev = -90%
    // Without the clamp, principal would near-zero out at -90% compounded.
    // The clamp at -50% keeps the band visible.
    const [p] = projectFromMetrics(10, 1000, -1000, 8000, [10]);
    // Low uses max(-0.5, -0.10 - 0.80) = -0.5
    expect(p!.low_cents).toBe(Math.round(10_000 * Math.pow(0.5, 10)));
  });

  it("returns one point per requested year", () => {
    expect(projectFromMetrics(1, 100, 700, 1200, [10, 20, 30])).toHaveLength(3);
    expect(projectFromMetrics(1, 100, 700, 1200, [5])).toHaveLength(1);
  });
});

describe("lookupSymbol", () => {
  it("uppercases the symbol and returns null when no row", async () => {
    env.DB_CACHE._stmt.first.mockResolvedValueOnce(null);
    const r = await lookupSymbol("vtsax", e);
    expect(r).toBeNull();
    const selectCall = calls.find((c) => c.sql.includes("SELECT") && c.sql.includes("fund_metrics"));
    expect(selectCall!.bindings).toEqual(["VTSAX"]);
  });

  it("maps row columns to the camelCase record", async () => {
    env.DB_CACHE._stmt.first.mockResolvedValueOnce({
      symbol: "VOO",
      name: "Vanguard S&P 500 ETF",
      asset_type: "etf",
      exchange: "NYSEARCA",
      latest_price_cents: 51234,
      cagr_10y_bps: 1102,
      stdev_10y_bps: 1480,
      expense_ratio_bps: 3,
      fetch_status: "ok",
      last_refreshed_at: "2026-05-26T00:00:00.000Z",
    });
    const r = await lookupSymbol("voo", e);
    expect(r).toEqual({
      symbol: "VOO",
      name: "Vanguard S&P 500 ETF",
      assetType: "etf",
      exchange: "NYSEARCA",
      latestPriceCents: 51234,
      cagr10yBps: 1102,
      stdev10yBps: 1480,
      expenseRatioBps: 3,
      fetchStatus: "ok",
      lastRefreshedAt: "2026-05-26T00:00:00.000Z",
    });
  });

  it("rejects an empty symbol without hitting D1", async () => {
    const r = await lookupSymbol("   ", e);
    expect(r).toBeNull();
    expect(env.DB_CACHE.prepare).not.toHaveBeenCalled();
  });
});

describe("lookupMany", () => {
  it("dedupes + uppercases symbols and builds a symbol-keyed map", async () => {
    env.DB_CACHE._stmt.all.mockResolvedValueOnce({
      results: [
        { symbol: "VTSAX", name: "Vanguard TSM", asset_type: "mutual_fund", exchange: null, latest_price_cents: 11000, cagr_10y_bps: 1052, stdev_10y_bps: 1500, expense_ratio_bps: 4, fetch_status: "ok", last_refreshed_at: null },
      ],
      meta: {},
      success: true,
    });
    const r = await lookupMany(["vtsax", "VTSAX", "  "], e);
    expect(r.size).toBe(1);
    expect(r.get("VTSAX")?.name).toBe("Vanguard TSM");
    // Single SELECT, one placeholder
    const selectCall = calls.find((c) => c.sql.includes("WHERE symbol IN"));
    expect(selectCall!.bindings).toEqual(["VTSAX"]);
  });

  it("returns empty map when input is empty", async () => {
    const r = await lookupMany([], e);
    expect(r.size).toBe(0);
    expect(env.DB_CACHE.prepare).not.toHaveBeenCalled();
  });
});

describe("ensurePlaceholder", () => {
  it("inserts as 'disabled' when FMP_API_KEY is unset", async () => {
    await ensurePlaceholder("FXAIX", e, { name: "Fidelity 500 Index", priority: 1 });
    const insert = calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO fund_metrics"));
    expect(insert).toBeDefined();
    // bindings: symbol, name, asset_type, exchange, status, priority
    expect(insert!.bindings[0]).toBe("FXAIX");
    expect(insert!.bindings[1]).toBe("Fidelity 500 Index");
    expect(insert!.bindings[4]).toBe("disabled");
    expect(insert!.bindings[5]).toBe(1);
  });

  it("inserts as 'pending' when FMP_API_KEY is set", async () => {
    env.FMP_API_KEY = "test-key";
    await ensurePlaceholder("VOO", e, { priority: 5 });
    const insert = calls.find((c) => c.sql.includes("INSERT OR IGNORE INTO fund_metrics"));
    expect(insert!.bindings[4]).toBe("pending");
  });

  it("bumps priority via MIN() when priority < 5 (user-requested)", async () => {
    await ensurePlaceholder("VOO", e, { priority: 1 });
    const bump = calls.find((c) => c.sql.includes("UPDATE fund_metrics") && c.sql.includes("MIN(priority"));
    expect(bump).toBeDefined();
    expect(bump!.bindings).toEqual([1, "VOO"]);
  });

  it("does NOT run the priority bump for default backfill priority", async () => {
    await ensurePlaceholder("VOO", e, { priority: 5 });
    const bump = calls.find((c) => c.sql.includes("MIN(priority"));
    expect(bump).toBeUndefined();
  });

  it("ignores an empty symbol", async () => {
    await ensurePlaceholder("   ", e);
    expect(env.DB_CACHE.prepare).not.toHaveBeenCalled();
  });
});

describe("searchCachedSymbols", () => {
  it("binds symbol-prefix LIKE first, name-contains second", async () => {
    env.DB_CACHE._stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    await searchCachedSymbols("voo", e, 5);
    const select = calls.find((c) => c.sql.includes("FROM fund_metrics") && c.sql.includes("LIKE"));
    expect(select!.bindings).toEqual(["VOO%", "%voo%", "VOO%", 5]);
  });

  it("returns empty array on empty query without hitting D1", async () => {
    const r = await searchCachedSymbols("   ", e);
    expect(r).toEqual([]);
    expect(env.DB_CACHE.prepare).not.toHaveBeenCalled();
  });
});

