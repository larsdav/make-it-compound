/**
 * Shared mapping-batch infrastructure (lib/budget-methods/categorize-shared).
 *
 * Covers the two behaviors behind the 2026-06-12 envelope incident:
 *  - tryExtractMappingArray recovers arrays from the shapes the model/runtime
 *    actually returns (parsed array, wrapped object, raw/truncated string);
 *  - runMappingBatch retries ONCE with the gateway cache bypassed when the
 *    first (possibly cache-poisoned) response is unparseable.
 */

import { tryExtractMappingArray, runMappingBatch, MAPPING_CACHE_TTL_SEC } from "@/lib/budget-methods/categorize-shared";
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
