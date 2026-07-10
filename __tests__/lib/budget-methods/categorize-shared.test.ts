/**
 * Shared mapping-batch infrastructure (lib/budget-methods/categorize-shared).
 *
 * Covers the two behaviors behind the 2026-06-12 envelope incident:
 *  - tryExtractMappingArray recovers arrays from the shapes the model/runtime
 *    actually returns (parsed array, wrapped object, raw/truncated string);
 *  - runMappingBatch retries ONCE with the gateway cache bypassed when the
 *    first (possibly cache-poisoned) response is unparseable.
 *
 * Also covers the per-method mapping NEGATIVE cache (2026-07-10) —
 * recentlyFailedMapIds / recordFailedMapIds — which stops a below-threshold
 * transaction from being resubmitted to the model on every dashboard read.
 */

import {
  tryExtractMappingArray,
  runMappingBatch,
  MAPPING_CACHE_TTL_SEC,
  recentlyFailedMapIds,
  recordFailedMapIds,
  MAPFAIL_CACHE_TTL_SEC,
} from "@/lib/budget-methods/categorize-shared";
import type { CompoundEnv } from "@/lib/db/env";

jest.mock("@/lib/ai/budget", () => ({
  recordAiCalls: jest.fn().mockResolvedValue(undefined),
}));
import { recordAiCalls as recordAiCallsImport } from "@/lib/ai/budget";
const recordAiCalls = recordAiCallsImport as jest.Mock;

const ROW = { id: "t1", envelope_id: "e1", confidence: 0.9 };

describe("tryExtractMappingArray", () => {
  it("returns a bare array as-is", () => {
    expect(tryExtractMappingArray([ROW])).toEqual([ROW]);
  });

  it.each(["results", "result", "output", "response", "data", "items", "mappings"])(
    "unwraps an array under the %s key", (key) => {
      expect(tryExtractMappingArray({ [key]: [ROW] })).toEqual([ROW]);
    });

  it("wraps a single mapping object (has a string id) in an array", () => {
    expect(tryExtractMappingArray(ROW)).toEqual([ROW]);
  });

  it("takes Object.values of an object-of-objects", () => {
    expect(tryExtractMappingArray({ "0": ROW, "1": { ...ROW, id: "t2" } }))
      .toEqual([ROW, { ...ROW, id: "t2" }]);
  });

  it("parses a bare JSON-array string", () => {
    expect(tryExtractMappingArray(JSON.stringify([ROW]))).toEqual([ROW]);
  });

  it("parses an array embedded in prose", () => {
    expect(tryExtractMappingArray(`Here you go:\n${JSON.stringify([ROW])}\nDone.`)).toEqual([ROW]);
  });

  it("salvages complete rows from a truncated array string", () => {
    const truncated = `[\n${JSON.stringify(ROW)},\n{"id":"t2","envelo`;
    expect(tryExtractMappingArray(truncated)).toEqual([ROW]);
  });

  it("returns null for unrecoverable input", () => {
    expect(tryExtractMappingArray("no json here")).toBeNull();
    expect(tryExtractMappingArray({ note: "hi" })).toBeNull();
    expect(tryExtractMappingArray(undefined)).toBeNull();
    expect(tryExtractMappingArray(42)).toBeNull();
  });
});

describe("runMappingBatch", () => {
  const opts = { feature: "envelope_mapping", prompt: "p", responseFormat: {} };

  function envWithAi(run: jest.Mock): CompoundEnv {
    return { AI: { run } } as unknown as CompoundEnv;
  }

  beforeEach(() => recordAiCalls.mockClear());

  it("returns the parsed array from a good cached-path response", async () => {
    const run = jest.fn().mockResolvedValue({ response: [ROW] });
    await expect(runMappingBatch(envWithAi(run), opts)).resolves.toEqual([ROW]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][2].gateway.cacheTtl).toBe(MAPPING_CACHE_TTL_SEC);
    expect(recordAiCalls).not.toHaveBeenCalled();
  });

  it("retries once with cache bypassed when the first response is unparseable", async () => {
    const run = jest.fn()
      .mockResolvedValueOnce({ response: "garbage" })
      .mockResolvedValueOnce({ response: [ROW] });
    await expect(runMappingBatch(envWithAi(run), opts)).resolves.toEqual([ROW]);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][2].gateway.skipCache).toBe(true);
    // The retry is an extra model call on top of the caller's per-batch count.
    expect(recordAiCalls).toHaveBeenCalledTimes(1);
  });

  it("throws a shape-only descriptor (no model output) when both attempts fail", async () => {
    const run = jest.fn().mockResolvedValue({ response: "MERCHANT SECRET garbage" });
    await expect(runMappingBatch(envWithAi(run), opts)).rejects.toThrow(
      /no parseable JSON in response \(string len=\d+, after uncached retry\)/,
    );
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("recentlyFailedMapIds / recordFailedMapIds (negative cache)", () => {
  const METHOD = "envelope";
  const WRITER = "writer-1";
  const KEY = `mapfail:${METHOD}:${WRITER}`;

  function envWithKv(kv: { get: jest.Mock; put: jest.Mock }): CompoundEnv {
    return { KV_CACHE: kv } as unknown as CompoundEnv;
  }

  function fakeKv(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial));
    return {
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      put: jest.fn(async (key: string, value: string, _opts?: { expirationTtl: number }) => {
        store.set(key, value);
      }),
    };
  }

  it("TTL constant is 48h", () => {
    expect(MAPFAIL_CACHE_TTL_SEC).toBe(48 * 60 * 60);
  });

  it("returns an empty map when there is no cached entry", async () => {
    const kv = fakeKv();
    const result = await recentlyFailedMapIds(envWithKv(kv), METHOD, WRITER);
    expect(result.size).toBe(0);
    expect(kv.get).toHaveBeenCalledWith(KEY);
  });

  it("excludes an expired entry but keeps a still-valid one (expired ids retry)", async () => {
    const now = Date.now();
    const kv = fakeKv({
      [KEY]: JSON.stringify({ expired: now - 1_000, valid: now + 60 * 60 * 1000 }),
    });
    const result = await recentlyFailedMapIds(envWithKv(kv), METHOD, WRITER);
    expect(result.has("expired")).toBe(false); // past its TTL — eligible to retry
    expect(result.has("valid")).toBe(true);
  });

  it("fails open (empty map) on corrupt JSON", async () => {
    const kv = fakeKv({ [KEY]: "not json" });
    const result = await recentlyFailedMapIds(envWithKv(kv), METHOD, WRITER);
    expect(result.size).toBe(0);
  });

  it("fails open (empty map, no throw) when KV_CACHE is unbound", async () => {
    const result = await recentlyFailedMapIds({} as unknown as CompoundEnv, METHOD, WRITER);
    expect(result.size).toBe(0);
  });

  it("is a no-op (no KV write) when nothing newly failed — a healthy pass costs zero writes", async () => {
    const kv = fakeKv();
    await recordFailedMapIds(envWithKv(kv), METHOD, WRITER, new Map(), []);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("merges newlyFailed with stillValid: fresh expiry for new ids, ORIGINAL expiry preserved for carried-forward ids", async () => {
    const kv = fakeKv();
    const oldExpiry = Date.now() + 1_000; // from an earlier pass, still valid
    await recordFailedMapIds(envWithKv(kv), METHOD, WRITER, new Map([["old", oldExpiry]]), ["new"]);

    expect(kv.put).toHaveBeenCalledTimes(1);
    const [key, value, opts] = kv.put.mock.calls[0] as [string, string, { expirationTtl: number }];
    expect(key).toBe(KEY);
    const written = JSON.parse(value) as Record<string, number>;
    expect(written.old).toBe(oldExpiry); // untouched — TTL not silently reset
    expect(written.new).toBeGreaterThan(Date.now());
    expect(opts.expirationTtl).toBe(MAPFAIL_CACHE_TTL_SEC);
  });

  it("fails open (never throws) when the KV write itself errors", async () => {
    const kv = fakeKv();
    kv.put.mockRejectedValueOnce(new Error("kv down"));
    await expect(
      recordFailedMapIds(envWithKv(kv), METHOD, WRITER, new Map(), ["t0"]),
    ).resolves.toBeUndefined();
  });
});
