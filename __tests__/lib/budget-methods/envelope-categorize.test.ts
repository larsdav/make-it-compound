/**
 * Envelope AI mapping degradation signal (lib/budget-methods/envelope/categorize).
 *
 * Regression guard for the 2026-06-22 false positive: the Gap-7
 * `ai_confidence_degradation` alert fired on ANY batch of >=10 transactions
 * that wrote 0 mappings — including the legitimate case where a user's sparse
 * envelopes simply don't cover the spend and the model confidently returns
 * "none" for every row. The refined heuristic must:
 *   - stay QUIET when the model confidently abstained (none-heavy batch), and
 *   - still FIRE when the model TRIED to map but every confident pick was
 *     rejected for low confidence (real degradation) or returned garbage ids.
 */

import type { CompoundEnv } from "@/lib/db/env";

// --- Mocks (declared with the `mock` prefix so jest.mock factories can close
//     over them despite hoisting). ---
const mockError = jest.fn();
jest.mock("@/lib/log", () => ({
  logger: {
    child: () => ({
      // Forward lazily — `import` is hoisted above `const mockError`, so the
      // module-scope logger.child() call must not touch mockError at import time.
      error: (...a: unknown[]) => mockError(...a),
      warn:  () => {},
      info:  () => {},
      debug: () => {},
    }),
  },
}));

const mockRunMappingBatch = jest.fn();
// Default: nothing cached — every test that doesn't care about the negative
// cache behaves exactly as it did before the cache existed.
const mockRecentlyFailedMapIds = jest.fn().mockResolvedValue(new Map());
const mockRecordFailedMapIds = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/budget-methods/categorize-shared", () => ({
  runMappingBatch: (...args: unknown[]) => mockRunMappingBatch(...args),
  recentlyFailedMapIds: (...args: unknown[]) => mockRecentlyFailedMapIds(...args),
  recordFailedMapIds: (...args: unknown[]) => mockRecordFailedMapIds(...args),
}));

jest.mock("@/lib/ai/budget", () => ({
  aiBudgetExhausted: jest.fn().mockResolvedValue(false),
  recordAiCalls:     jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/ai/opt-out", () => ({
  isAiOptedOut: jest.fn().mockResolvedValue(false),
}));

jest.mock("@/lib/budget-methods/mapping-rules", () => ({
  applyMappingRules: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/budget-methods/category-links", () => ({
  applyCategoryLinks: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/budget-methods/target-links", () => ({
  applyBucketLinksForNewMappings: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/budget-methods/merchant-automap", () => ({
  // No abstained merchants — everything is auto-mappable for the test.
  partitionAbstained: jest.fn(async (_e: unknown, _u: string, txns: unknown[]) => ({
    autoMappable: txns,
    abstained:    [],
  })),
}));
jest.mock("@/lib/analytics/events", () => ({
  trackEvent: jest.fn(),
}));
jest.mock("@/lib/budget-methods/mapping", () => ({
  refreshTransactionEmbeddings: jest.fn().mockResolvedValue(undefined),
}));

const mockDbListEnvelopes = jest.fn();
const mockDbInsert = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/budget-methods/envelope/setup", () => ({
  dbListEnvelopes:           (...a: unknown[]) => mockDbListEnvelopes(...a),
  dbInsertAiEnvelopeMappings: (...a: unknown[]) => mockDbInsert(...a),
}));

import {
  mapTransactionsToEnvelopes,
  mapUnmappedTransactions,
} from "@/lib/budget-methods/envelope/categorize";

const env = { DB_CORE: {} } as unknown as CompoundEnv;
const ENVELOPES = [{ id: "e1", name: "Groceries" }];

/** Build n txns; the model row for each comes from `row(i)`. */
function txns(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`, merchant: `M${i}`, amountCents: 1000, date: "2026-06-01",
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDbListEnvelopes.mockResolvedValue(ENVELOPES);
  mockRecentlyFailedMapIds.mockResolvedValue(new Map());
});

describe("mapTransactionsToEnvelopes — stats classification", () => {
  const input = txns(4).map((t) => ({ id: t.id, merchant: t.merchant, amountCents: t.amountCents }));

  it("classifies each miss reason and counts mapped/missing", async () => {
    mockRunMappingBatch.mockResolvedValue([
      { id: "t0", envelope_id: "e1",   confidence: 0.95 }, // mapped
      { id: "t1", envelope_id: "none", confidence: 0.99 }, // none (confident abstain)
      { id: "t2", envelope_id: "e1",   confidence: 0.40 }, // belowThreshold (valid id, low conf)
      { id: "t3", envelope_id: "e999", confidence: 0.95 }, // invalidId (unknown id)
      // t? omitted entirely → missing (none omitted here; all 4 returned)
    ]);

    const { stats, results } = await mapTransactionsToEnvelopes(env, input, ENVELOPES);

    expect(stats).toEqual({
      attempted: 4, mapped: 1, none: 1, belowThreshold: 1, invalidId: 1, missing: 0,
    });
    expect(results.get("t0")?.envelopeId).toBe("e1");
    expect(results.get("t2")?.envelopeId).toBeNull(); // rejected for low confidence
  });

  it("counts rows the model never returned as missing", async () => {
    mockRunMappingBatch.mockResolvedValue([
      { id: "t0", envelope_id: "e1", confidence: 0.9 },
    ]);
    const { stats } = await mapTransactionsToEnvelopes(env, input, ENVELOPES);
    expect(stats.mapped).toBe(1);
    expect(stats.missing).toBe(3);
  });
});

describe("mapUnmappedTransactions — degradation alert gating", () => {
  function modelReturns(rows: (i: number) => { envelope_id: string; confidence: number }) {
    mockRunMappingBatch.mockImplementation(async (_env: unknown, opts: { prompt: string }) => {
      // Echo a row per txn id present in the prompt.
      const ids = [...opts.prompt.matchAll(/^(t\d+) \|/gm)].map((m) => m[1]!);
      return ids.map((id) => ({ id, ...rows(Number(id.slice(1))) }));
    });
  }

  it("does NOT alert when the model confidently abstains on every row (sparse envelopes)", async () => {
    modelReturns(() => ({ envelope_id: "none", confidence: 0.97 }));

    const written = await mapUnmappedTransactions(env, "user-1", txns(12));

    expect(written).toBe(0);
    const degraded = mockError.mock.calls.find(([evt]) => evt === "ai_confidence_degradation");
    expect(degraded).toBeUndefined();
  });

  it("alerts when the model rejects every confident pick for low confidence", async () => {
    modelReturns(() => ({ envelope_id: "e1", confidence: 0.42 }));

    const written = await mapUnmappedTransactions(env, "user-1", txns(12));

    expect(written).toBe(0);
    const degraded = mockError.mock.calls.find(([evt]) => evt === "ai_confidence_degradation");
    expect(degraded).toBeDefined();
    expect(degraded?.[1]).toMatchObject({
      attempted: 12, belowThreshold: 12, none: 0,
      fingerprint: ["ai_confidence_degradation", "envelope"],
    });
  });

  it("does not alert when the model maps confidently (healthy pass)", async () => {
    modelReturns(() => ({ envelope_id: "e1", confidence: 0.9 }));

    const written = await mapUnmappedTransactions(env, "user-1", txns(12));

    expect(written).toBe(12);
    const degraded = mockError.mock.calls.find(([evt]) => evt === "ai_confidence_degradation");
    expect(degraded).toBeUndefined();
  });
});

describe("mapUnmappedTransactions — negative cache wiring (2026-07-10)", () => {
  it("excludes an id already in the negative cache from the batch sent to the model", async () => {
    mockRecentlyFailedMapIds.mockResolvedValue(new Map([["t0", Date.now() + 1_000]]));
    mockRunMappingBatch.mockResolvedValue([
      { id: "t1", envelope_id: "e1", confidence: 0.9 },
    ]);

    const written = await mapUnmappedTransactions(env, "user-1", txns(2)); // t0, t1

    expect(mockRunMappingBatch).toHaveBeenCalledTimes(1);
    const [, opts] = mockRunMappingBatch.mock.calls[0] as [unknown, { prompt: string }];
    // Only t1 reached the model — t0 was filtered out before the prompt was built.
    expect(opts.prompt).not.toMatch(/^t0 \|/m);
    expect(opts.prompt).toMatch(/^t1 \|/m);
    expect(written).toBe(1);
  });

  it("never calls recordFailedMapIds when the batch threw (aiRan stays false) — a transient error can't poison the cache", async () => {
    mockRunMappingBatch.mockRejectedValue(new Error("model unavailable"));

    await mapUnmappedTransactions(env, "user-1", txns(3));

    expect(mockRecordFailedMapIds).not.toHaveBeenCalled();
  });

  it("never records ids from a batch that THREW when a sibling batch succeeded — aiRan alone must not poison the cache", async () => {
    // 21 txns → two batches (BATCH_SIZE 20): batch 0 = t0..t19, batch 1 = [t20].
    // Batch 0 returns (everything below threshold → genuinely failed ids);
    // batch 1 throws (transient error). aiRan is true because SOME batch ran,
    // but t20 never got a model response, so it must NOT enter the cache.
    mockRunMappingBatch
      .mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, envelope_id: "e1", confidence: 0.3 })),
      )
      .mockRejectedValueOnce(new Error("model unavailable"));

    await mapUnmappedTransactions(env, "user-1", txns(21));

    expect(mockRecordFailedMapIds).toHaveBeenCalledTimes(1);
    const newlyFailed = mockRecordFailedMapIds.mock.calls[0][4] as string[];
    expect(newlyFailed).toEqual(Array.from({ length: 20 }, (_, i) => `t${i}`));
    expect(newlyFailed).not.toContain("t20");
  });

  it("records ids that stayed below threshold after a genuine pass, preserving the still-valid map read earlier", async () => {
    const stillValid = new Map([["prior-stuck", Date.now() + 60_000]]);
    mockRecentlyFailedMapIds.mockResolvedValue(stillValid);
    mockRunMappingBatch.mockResolvedValue([
      { id: "t0", envelope_id: "e1", confidence: 0.3 }, // below threshold
      { id: "t1", envelope_id: "e1", confidence: 0.95 }, // mapped
    ]);

    await mapUnmappedTransactions(env, "user-1", txns(2)); // t0, t1

    expect(mockRecordFailedMapIds).toHaveBeenCalledWith(
      env, "envelope", "user-1", stillValid, ["t0"],
    );
  });
});
