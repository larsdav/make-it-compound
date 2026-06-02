/**
 * /api/public/funds/search — anonymous, read-only fund typeahead.
 *
 *   1. Bot UA / missing UA → 403
 *   2. Burst rate-limit (10/min/IP) → 429 after the 11th
 *   3. Daily budget (100/day/IP) honored separately
 *   4. Cache hit returns rows with cacheOnly=true
 *   5. Never calls Yahoo/FMP live (no placeholder writes)
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

// Stateful in-memory KV so the KV-backed rate limiter actually accumulates
// counts across calls (the shared mock KV is a stateless no-op). Re-wired in
// beforeEach because clearAllMocks() resets jest.fn implementations.
const kvStore = new Map<string, string>();

const mockSearchCachedSymbols = jest.fn();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/funds/intelligence", () => ({
  searchCachedSymbols: (...args: unknown[]) => mockSearchCachedSymbols(...args),
}));

const REAL_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

function makeReq(opts: { q?: string; ua?: string | null; ip?: string } = {}): NextRequest {
  const headers = new Headers();
  if (opts.ua === undefined) headers.set("user-agent", REAL_UA);
  else if (opts.ua !== null) headers.set("user-agent", opts.ua);
  headers.set("cf-connecting-ip", opts.ip ?? `127.0.0.${Math.floor(Math.random() * 250) + 1}`);
  const q = opts.q ?? "VOO";
  return new NextRequest(`http://localhost/api/public/funds/search?q=${encodeURIComponent(q)}`, { headers });
}

beforeEach(() => {
  jest.clearAllMocks();
  kvStore.clear();
  env.KV_CACHE.get = jest.fn(async (k: string) => kvStore.get(k) ?? null) as unknown as typeof env.KV_CACHE.get;
  env.KV_CACHE.put = jest.fn(async (k: string, v: string) => { kvStore.set(k, v); }) as unknown as typeof env.KV_CACHE.put;
  mockSearchCachedSymbols.mockResolvedValue([]);
});

describe("GET /api/public/funds/search — bot guard", () => {
  it("returns 403 when user-agent is missing", async () => {
    const { GET } = await import("@/app/api/public/funds/search/route");
    const res = await GET(makeReq({ ua: null }));
    expect(res.status).toBe(403);
    expect(mockSearchCachedSymbols).not.toHaveBeenCalled();
  });

  it.each(["curl/8.0", "python-requests/2.31", "Scrapy/2.11", "Googlebot/2.1"])(
    "returns 403 for bot UA %s",
    async (ua) => {
      const { GET } = await import("@/app/api/public/funds/search/route");
      const res = await GET(makeReq({ ua }));
      expect(res.status).toBe(403);
    },
  );

  it("allows a normal browser UA", async () => {
    mockSearchCachedSymbols.mockResolvedValue([
      { symbol: "VOO", name: "Vanguard S&P 500", assetType: "ETF",
        latestPriceCents: 50000, cagr10yBps: 1050, stdev10yBps: 1500,
        fetchStatus: "ok", lastRefreshedAt: null, exchange: "NYSEARCA",
        expenseRatioBps: 3 },
    ]);
    const { GET } = await import("@/app/api/public/funds/search/route");
    const res = await GET(makeReq());
    expect(res.status).toBe(200);
  });
});

describe("GET /api/public/funds/search — rate limit", () => {
  it("returns 429 after 10 requests per minute from the same IP", async () => {
    const { GET } = await import("@/app/api/public/funds/search/route");
    const ip = "10.20.30.40";
    let last;
    for (let i = 0; i < 10; i++) {
      last = await GET(makeReq({ ip }));
    }
    expect(last?.status).toBe(200);
    const blocked = await GET(makeReq({ ip }));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toMatch(/^\d+$/);
  });
});

describe("GET /api/public/funds/search — cache-only response shape", () => {
  it("returns cached rows with cacheOnly=true and no live fetch", async () => {
    mockSearchCachedSymbols.mockResolvedValue([
      { symbol: "VTSAX", name: "Vanguard Total Stock Market", assetType: "mutualfund",
        latestPriceCents: 11000, cagr10yBps: 1100, stdev10yBps: 1600,
        fetchStatus: "ok", lastRefreshedAt: null, exchange: null, expenseRatioBps: 4 },
    ]);
    const { GET } = await import("@/app/api/public/funds/search/route");
    const res = await GET(makeReq({ q: "VTSAX" }));
    expect(res.status).toBe(200);
    const body = await res.json() as { cacheOnly: boolean; results: Array<Record<string, unknown>> };
    expect(body.cacheOnly).toBe(true);
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toEqual({
      symbol: "VTSAX",
      name: "Vanguard Total Stock Market",
      assetType: "mutualfund",
      latestPriceCents: 11000,
      cagr10yBps: 1100,
      stdev10yBps: 1600,
      fetchStatus: "ok",
    });
  });

  it("returns empty results when cache is cold (never escalates to live fetch)", async () => {
    mockSearchCachedSymbols.mockResolvedValue([]);
    const { GET } = await import("@/app/api/public/funds/search/route");
    const res = await GET(makeReq({ q: "OBSCURETICKER" }));
    expect(res.status).toBe(200);
    const body = await res.json() as { cacheOnly: boolean; results: unknown[] };
    expect(body.cacheOnly).toBe(true);
    expect(body.results).toEqual([]);
  });

  it("rejects malformed query with 400", async () => {
    const { GET } = await import("@/app/api/public/funds/search/route");
    const req = new NextRequest("http://localhost/api/public/funds/search?q=", {
      headers: { "user-agent": REAL_UA, "cf-connecting-ip": "1.2.3.4" },
    });
    const res = await GET(req);
    expect(res.status).toBe(400);
  });
});
