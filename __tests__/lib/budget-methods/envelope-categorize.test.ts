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
jest.mock("@/lib/budget-methods/categorize-shared", () => ({
  runMappingBatch: (...args: unknown[]) => mockRunMappingBatch(...args),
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
