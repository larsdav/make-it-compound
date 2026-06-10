/**
 * Unit tests for rateLimitKv (lib/rate-limit.ts) — the KV-backed,
 * cross-isolate rate limiter guarding auth-adjacent endpoints (magic-link
 * issuance, coach connect-code lookups, coach applications).
 *
 * Unlike the in-process rateLimit(), this one survives isolate churn —
 * its correctness rests on the KV read-modify-write cycle:
 *   - new/expired window → write count=1 with a TTL that outlives the window
 *   - live window → increment, allow while count <= limit
 *   - corrupted KV value → treated as a fresh window (fail open, never throw)
 *   - keys are namespaced under the fixed "rl:" prefix
 */

import { rateLimitKv } from "@/lib/rate-limit";
import { mockKVNamespace } from "../../__mocks__/cfEnvMock";
import type { KVNamespace } from "@cloudflare/workers-types";

const RealDateNow = Date.now.bind(global.Date);

afterEach(() => {
  global.Date.now = RealDateNow;
});

function fakeNow(ms: number) {
  global.Date.now = jest.fn().mockReturnValue(ms);
}

function makeKv(stored?: unknown) {
  const kv = mockKVNamespace();
  if (stored !== undefined) {
    kv.get.mockResolvedValue(typeof stored === "string" ? stored : JSON.stringify(stored));
  }
  return kv;
}

const asKV = (kv: ReturnType<typeof mockKVNamespace>) => kv as unknown as KVNamespace;

describe("new window", () => {
  it("allows the first request and writes count=1 under the rl: prefix", async () => {
    fakeNow(100_000);
    const kv = makeKv();

    const res = await rateLimitKv(asKV(kv), "ip:1.2.3.4", 5, 60_000);

    expect(res).toEqual({ allowed: true, remaining: 4, resetAt: 160_000 });
    expect(kv.get).toHaveBeenCalledWith("rl:ip:1.2.3.4");
    expect(kv.put).toHaveBeenCalledWith(
      "rl:ip:1.2.3.4",
      JSON.stringify({ count: 1, resetAt: 160_000 }),
      // TTL must outlive the window: ceil(60s) + 5s slack.
      { expirationTtl: 65 },
    );
  });

  it("clamps the KV TTL to the 60s KV minimum for short windows", async () => {
    fakeNow(100_000);
    const kv = makeKv();

    await rateLimitKv(asKV(kv), "k", 5, 10_000); // 10s window → TTL would be 15s

    const opts = kv.put.mock.calls[0]![2] as { expirationTtl: number };
    expect(opts.expirationTtl).toBe(60);
  });
});

describe("live window counting", () => {
  it("increments the stored count and allows while under the limit", async () => {
    fakeNow(100_000);
    const kv = makeKv({ count: 2, resetAt: 150_000 });

    const res = await rateLimitKv(asKV(kv), "k", 5, 60_000);

    expect(res).toEqual({ allowed: true, remaining: 2, resetAt: 150_000 });
    expect(kv.put).toHaveBeenCalledWith(
      "rl:k",
      JSON.stringify({ count: 3, resetAt: 150_000 }),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("allows the request that exactly reaches the limit", async () => {
    fakeNow(100_000);
    const kv = makeKv({ count: 4, resetAt: 150_000 });
    const res = await rateLimitKv(asKV(kv), "k", 5, 60_000);
    expect(res.allowed).toBe(true);
    expect(res.remaining).toBe(0);
  });

  it("blocks once the count exceeds the limit, remaining floored at 0", async () => {
    fakeNow(100_000);
    const kv = makeKv({ count: 5, resetAt: 150_000 });
    const res = await rateLimitKv(asKV(kv), "k", 5, 60_000);
    expect(res.allowed).toBe(false);
    expect(res.remaining).toBe(0);
    expect(res.resetAt).toBe(150_000);
  });

  it("keeps blocking (and counting) well past the limit without going negative", async () => {
    fakeNow(100_000);
    const kv = makeKv({ count: 50, resetAt: 150_000 });
    const res = await rateLimitKv(asKV(kv), "k", 5, 60_000);
    expect(res.allowed).toBe(false);
    expect(res.remaining).toBe(0);
  });
});

describe("window expiry", () => {
  it("treats a stored window whose resetAt has passed as a fresh window", async () => {
    fakeNow(200_000);
    const kv = makeKv({ count: 99, resetAt: 150_000 }); // expired

    const res = await rateLimitKv(asKV(kv), "k", 5, 60_000);

    expect(res).toEqual({ allowed: true, remaining: 4, resetAt: 260_000 });
  });

  it("treats resetAt exactly equal to now as expired (boundary)", async () => {
    fakeNow(150_000);
    const kv = makeKv({ count: 99, resetAt: 150_000 });
    const res = await rateLimitKv(asKV(kv), "k", 1, 60_000);
    expect(res.allowed).toBe(true);
  });
});

describe("resilience", () => {
  it("treats a corrupted KV value as a fresh window instead of throwing", async () => {
    fakeNow(100_000);
    const kv = makeKv("not-json{");
    const res = await rateLimitKv(asKV(kv), "k", 5, 60_000);
    expect(res.allowed).toBe(true);
    expect(res.remaining).toBe(4);
  });

  it("isolates keys — a blocked key never affects another", async () => {
    fakeNow(100_000);
    const kv = mockKVNamespace();
    kv.get.mockImplementation(async (key: string) =>
      key === "rl:hot" ? JSON.stringify({ count: 10, resetAt: 150_000 }) : null,
    );

    const hot  = await rateLimitKv(asKV(kv), "hot",  5, 60_000);
    const cold = await rateLimitKv(asKV(kv), "cold", 5, 60_000);

    expect(hot.allowed).toBe(false);
    expect(cold.allowed).toBe(true);
  });
});
