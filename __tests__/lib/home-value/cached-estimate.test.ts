/**
 * Tests for lib/home-value/cached-estimate.ts — the preview→commit de-dupe
 * cache added after the 2026-07-10 cost audit found `previewHomeValue`,
 * `addHomeWithValue`, and `linkHomeValue` (plus their REST mirrors) each
 * independently billing an AVM provider lookup for the IDENTICAL address
 * seconds apart. Mocks global.fetch (RentCast), same style as rentcast.test.ts.
 */

import { estimateByAddressCached } from "@/lib/home-value/cached-estimate";
import { __resetHomeValueProviderForTests, HomeValueError } from "@/lib/home-value";

const ADDR = { line1: "123 Main St", city: "Austin", state: "TX", postalCode: "78701" };

/** In-memory KV so cache state genuinely persists across calls within a test
 *  — the way the real KV_CACHE binding would across a preview→commit pair. */
function fakeKv() {
  const store = new Map<string, string>();
  return {
    get:    jest.fn(async (key: string) => store.get(key) ?? null),
    put:    jest.fn(async (key: string, value: string) => { store.set(key, value); }),
    delete: jest.fn(async (key: string) => { store.delete(key); }),
    list:   jest.fn(),
  };
}

function jsonRes(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) } as unknown as Response;
}
function errRes(status: number, text = "err") {
  return { ok: false, status, json: async () => ({}), text: async () => text } as unknown as Response;
}

beforeEach(() => {
  __resetHomeValueProviderForTests();
  process.env.RENTCAST_API_KEY = "rc_test_key";
  delete process.env.HOME_VALUE_PROVIDER;
});

describe("estimateByAddressCached", () => {
  it("calls the provider once on a miss, then serves a repeat lookup from cache", async () => {
    const kv = fakeKv();
    const env = { KV_CACHE: kv } as never;
    const fetchSpy = jest.fn(async () => jsonRes({ price: 500000, id: "prop_1" }));
    global.fetch = fetchSpy as unknown as typeof fetch;

    const first = await estimateByAddressCached(env, ADDR);
    expect(first.valueCents).toBe(50_000_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Second lookup for the SAME address — the module is deliberately not
    // per-user, so this stands in for "a second caller" (another household
    // member, or the same user's commit step) within the TTL window.
    const second = await estimateByAddressCached(env, ADDR);
    expect(second).toEqual(first);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("normalizes case/whitespace so equivalently-formatted addresses share one cache entry", async () => {
    const kv = fakeKv();
    const env = { KV_CACHE: kv } as never;
    const fetchSpy = jest.fn(async () => jsonRes({ price: 250000 }));
    global.fetch = fetchSpy as unknown as typeof fetch;

    await estimateByAddressCached(env, ADDR);
    await estimateByAddressCached(env, {
      line1: "  123   Main St  ",
      city: "AUSTIN",
      state: " tx ",
      postalCode: "78701",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does NOT cache a provider error — the next attempt retries the live provider", async () => {
    const kv = fakeKv();
    const env = { KV_CACHE: kv } as never;
    const fetchSpy = jest.fn(async () => errRes(429));
    global.fetch = fetchSpy as unknown as typeof fetch;

    await expect(estimateByAddressCached(env, ADDR)).rejects.toBeInstanceOf(HomeValueError);
    await expect(estimateByAddressCached(env, ADDR)).rejects.toBeInstanceOf(HomeValueError);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("a different address is a separate cache entry — its own provider call", async () => {
    const kv = fakeKv();
    const env = { KV_CACHE: kv } as never;
    const fetchSpy = jest.fn(async () => jsonRes({ price: 300000 }));
    global.fetch = fetchSpy as unknown as typeof fetch;

    await estimateByAddressCached(env, ADDR);
    await estimateByAddressCached(env, { ...ADDR, line1: "456 Other Ave" });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
