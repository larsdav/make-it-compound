/**
 * GET /api/search — KV response cache (2026-07-16, Workers-AI cost fix).
 *
 * Content search is a PUBLIC unauthenticated marketing surface with
 * search-as-you-type (350ms client debounce), and every request that reaches
 * `searchContent` runs a query embedding + (3+ results) a reranker call — two
 * model calls per keystroke-that-clears-the-debounce with no cache in front.
 * These tests pin:
 *   - a cache HIT never calls `searchContent` (the actual cost saved),
 *   - a cache HIT still fires `writeMetric` (search-strategy mining must not
 *     lose a data point just because the response was cached),
 *   - the cache key is tier-scoped (a free-tier cache entry must not leak
 *     locked/unlocked results to a different tier),
 *   - a cache MISS calls `searchContent`, writes the metric once, and
 *     populates the cache for next time (mirrors the sibling
 *     app/api/search/answer/route.ts pattern).
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/rate-limit", () => ({
  rateLimit:   jest.fn(() => ({ allowed: true, resetAt: Date.now() + 60_000 })),
  rateLimitKv: jest.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

const mockSearchContent = jest.fn();
jest.mock("@/lib/ai/embeddings", () => ({
  searchContent: (...args: unknown[]) => mockSearchContent(...args),
}));

const mockResolveContentTier = jest.fn();
jest.mock("@/lib/search/content-tier", () => ({
  resolveContentTier: () => mockResolveContentTier(),
}));

const mockWriteMetric = jest.fn();
jest.mock("@/lib/analytics/metric", () => ({
  writeMetric: (...args: unknown[]) => mockWriteMetric(...args),
}));

import { GET } from "@/app/api/search/route";

function makeReq(q: string): NextRequest {
  return new NextRequest(`https://makeitcompound.com/api/search?q=${encodeURIComponent(q)}`);
}

const SAMPLE_RESULTS = [
  { documentId: "doc-1", title: "Envelope budgeting 101", slug: "envelope-101", type: "blog_post" as const, score: 0.7, isPremium: false, tier: "free" as const, locked: false },
];

beforeEach(() => {
  jest.clearAllMocks();
  mockResolveContentTier.mockResolvedValue("free");
  mockSearchContent.mockResolvedValue(SAMPLE_RESULTS);
  (env.KV_CACHE.get as jest.Mock).mockResolvedValue(null);
  (env.KV_CACHE.put as jest.Mock).mockResolvedValue(undefined);
});

describe("GET /api/search — response cache", () => {
  it("a cache MISS calls searchContent, writes the metric, and populates the cache", async () => {
    const res = await GET(makeReq("envelope"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { results: unknown[]; tier: string };
    expect(json.results).toEqual(SAMPLE_RESULTS);

    expect(mockSearchContent).toHaveBeenCalledTimes(1);
    expect(mockWriteMetric).toHaveBeenCalledTimes(1);
    expect(mockWriteMetric).toHaveBeenCalledWith(
      env,
      "marketing.content_search",
      expect.objectContaining({ value: 1, value2: SAMPLE_RESULTS.length, label1: "envelope" }),
    );

    // Cache populated with the results payload, 1h TTL, tier-scoped key.
    expect(env.KV_CACHE.put).toHaveBeenCalledTimes(1);
    const [key, value, opts] = (env.KV_CACHE.put as jest.Mock).mock.calls[0]!;
    expect(key).toMatch(/^content_search:free:[0-9a-f]{64}$/);
    expect(JSON.parse(value)).toEqual(SAMPLE_RESULTS);
    expect(opts).toEqual({ expirationTtl: 3600 });
  });

  it("a cache HIT never calls searchContent, but STILL fires writeMetric", async () => {
    // KVNamespace.get(key, "json") returns the ALREADY-PARSED value — the
    // mock (unlike the real binding) doesn't parse a string arg, so seed it
    // with the parsed shape directly.
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue(SAMPLE_RESULTS);

    const res = await GET(makeReq("envelope"));
    const json = (await res.json()) as { results: unknown[]; tier: string };
    expect(json.results).toEqual(SAMPLE_RESULTS);

    // The actual cost saved: no embedding/reranker call on a cache hit.
    expect(mockSearchContent).not.toHaveBeenCalled();
    // Search-strategy mining must not lose a data point to the cache.
    expect(mockWriteMetric).toHaveBeenCalledTimes(1);
    expect(mockWriteMetric).toHaveBeenCalledWith(
      env,
      "marketing.content_search",
      expect.objectContaining({ value: 1, value2: SAMPLE_RESULTS.length, label1: "envelope" }),
    );
    // A hit never re-writes the cache.
    expect(env.KV_CACHE.put).not.toHaveBeenCalled();
  });

  it("the cache key is scoped by tier — the same query for a different tier is a separate entry", async () => {
    mockResolveContentTier.mockResolvedValue("subscriber");
    await GET(makeReq("envelope"));
    const [freeKey] = (env.KV_CACHE.get as jest.Mock).mock.calls[0]!;

    jest.clearAllMocks();
    mockResolveContentTier.mockResolvedValue("free");
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue(null);
    await GET(makeReq("envelope"));
    const [subscriberKey] = (env.KV_CACHE.get as jest.Mock).mock.calls[0]!;

    expect(freeKey).not.toEqual(subscriberKey);
  });

  it("normalizes whitespace/case for the cache key but sends the ORIGINAL trimmed query to searchContent", async () => {
    await GET(makeReq("  Envelope   Budget  "));
    // The query passed to searchContent is only outer-trimmed (route's
    // existing behavior) — internal casing/spacing is untouched, so the
    // embedding is computed from what the user actually typed.
    expect(mockSearchContent).toHaveBeenCalledWith("Envelope   Budget", "free", env, 8);
    const [differentCasingKey] = (env.KV_CACHE.get as jest.Mock).mock.calls[0]!;

    jest.clearAllMocks();
    mockResolveContentTier.mockResolvedValue("free");
    mockSearchContent.mockResolvedValue(SAMPLE_RESULTS);
    (env.KV_CACHE.get as jest.Mock).mockResolvedValue(null);
    await GET(makeReq("envelope budget"));
    const [normalizedEquivalentKey] = (env.KV_CACHE.get as jest.Mock).mock.calls[0]!;

    // "  Envelope   Budget  " and "envelope budget" normalize (trim + lower +
    // collapse whitespace) to the same cache key even though the raw queries
    // sent to searchContent differ.
    expect(differentCasingKey).toEqual(normalizedEquivalentKey);
  });

  it("does not cache an empty result set (never pins 'no results' for an hour)", async () => {
    mockSearchContent.mockResolvedValue([]);
    const res = await GET(makeReq("zzzznomatch"));
    const json = (await res.json()) as { results: unknown[] };
    expect(json.results).toEqual([]);
    expect(env.KV_CACHE.put).not.toHaveBeenCalled();
    // Metric still fires even though nothing was cached.
    expect(mockWriteMetric).toHaveBeenCalledTimes(1);
  });

  it("a KV read failure fails open — falls through to searchContent rather than erroring", async () => {
    (env.KV_CACHE.get as jest.Mock).mockRejectedValue(new Error("KV unavailable"));
    const res = await GET(makeReq("envelope"));
    expect(res.status).toBe(200);
    expect(mockSearchContent).toHaveBeenCalledTimes(1);
  });

  it("a KV write failure fails open — the response still returns normally", async () => {
    (env.KV_CACHE.put as jest.Mock).mockRejectedValue(new Error("KV unavailable"));
    const res = await GET(makeReq("envelope"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { results: unknown[] };
    expect(json.results).toEqual(SAMPLE_RESULTS);
  });
});
