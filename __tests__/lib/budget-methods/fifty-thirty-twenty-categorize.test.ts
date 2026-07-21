/**
 * 50/30/20 pre-AI static PFC pass (migration 0141, lib/budget-methods/
 * fifty-thirty-twenty/categorize.ts's mapUnmappedToBuckets).
 *
 * A transaction whose Plaid personal_finance_category resolves via the
 * static needs/wants map (pfc-mapping.ts) AND whose confidence_level is
 * VERY_HIGH is inserted as source='pfc' and skipped from the AI batch
 * entirely — the AI-skip cost lever this migration adds. Anything short of
 * that (lower confidence, or a PFC code with no static mapping) must still
 * reach the model exactly as before.
 */

import type { CompoundEnv } from "@/lib/db/env";

const mockRunMappingBatch = jest.fn().mockResolvedValue([]);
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
jest.mock("@/lib/budget-methods/merchant-automap", () => ({
  partitionAbstained: jest.fn(async (_e: unknown, _u: string, txns: unknown[]) => ({
    autoMappable: txns,
    abstained:    [],
  })),
}));
jest.mock("@/lib/budget-methods/mapping", () => ({
  refreshTransactionEmbeddings: jest.fn().mockResolvedValue(undefined),
}));

const mockDbListCategories = jest.fn().mockResolvedValue([]);
const mockDbInsert = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/budget-methods/fifty-thirty-twenty/setup", () => ({
  dbListFiftyThirtyTwentyCategories: (...a: unknown[]) => mockDbListCategories(...a),
  dbInsertAiBucketMappings:          (...a: unknown[]) => mockDbInsert(...a),
}));

import { mapUnmappedToBuckets } from "@/lib/budget-methods/fifty-thirty-twenty/categorize";

const env = { DB_CORE: {} } as unknown as CompoundEnv;

beforeEach(() => {
  jest.clearAllMocks();
  mockDbListCategories.mockResolvedValue([]);
  mockRecentlyFailedMapIds.mockResolvedValue(new Map());
});

describe("mapUnmappedToBuckets — pre-AI PFC pass", () => {
  it("maps a VERY_HIGH-confidence, statically-resolvable PFC code without calling the model", async () => {
    const written = await mapUnmappedToBuckets(env, "user-1", [
      {
        id: "t0", merchant: "Whole Foods", amountCents: 5000,
        pfcPrimary: "FOOD_AND_DRINK", pfcDetailed: "FOOD_AND_DRINK_GROCERIES", pfcConfidence: "VERY_HIGH",
      },
    ]);

    expect(written).toBe(1);
    expect(mockDbInsert).toHaveBeenCalledWith(
      env.DB_CORE, "user-1",
      [{ transactionId: "t0", bucket: "needs", categoryId: null }],
      "pfc",
    );
    expect(mockRunMappingBatch).not.toHaveBeenCalled();
  });

  it("falls through to AI when confidence is HIGH but not VERY_HIGH", async () => {
    mockRunMappingBatch.mockResolvedValue([
      { id: "t0", bucket: "needs", category_id: null, confidence: 0.9 },
    ]);

    await mapUnmappedToBuckets(env, "user-1", [
      {
        id: "t0", merchant: "Whole Foods", amountCents: 5000,
        pfcPrimary: "FOOD_AND_DRINK", pfcDetailed: "FOOD_AND_DRINK_GROCERIES", pfcConfidence: "HIGH",
      },
    ]);

    expect(mockRunMappingBatch).toHaveBeenCalledTimes(1);
    // The static-map insert (source='pfc') must never fire for this row.
    expect(mockDbInsert).not.toHaveBeenCalledWith(
      expect.anything(), expect.anything(),
      expect.arrayContaining([expect.objectContaining({ transactionId: "t0" })]),
      "pfc",
    );
  });

  it("falls through to AI when VERY_HIGH confidence has no static mapping (e.g. bank fees)", async () => {
    mockRunMappingBatch.mockResolvedValue([]);

    await mapUnmappedToBuckets(env, "user-1", [
      {
        id: "t0", merchant: "Overdraft Fee", amountCents: 3500,
        pfcPrimary: "BANK_FEES", pfcDetailed: "BANK_FEES_OVERDRAFT_FEES", pfcConfidence: "VERY_HIGH",
      },
    ]);

    expect(mockRunMappingBatch).toHaveBeenCalledTimes(1);
  });

  it("falls through to AI when pfc fields are absent (pre-0140 rows / manual entries)", async () => {
    mockRunMappingBatch.mockResolvedValue([]);

    await mapUnmappedToBuckets(env, "user-1", [
      { id: "t0", merchant: "Some Merchant", amountCents: 1200 },
    ]);

    expect(mockRunMappingBatch).toHaveBeenCalledTimes(1);
  });

  it("only sends the non-PFC-resolved transactions to the model in a mixed batch", async () => {
    mockRunMappingBatch.mockImplementation(async (_env: unknown, opts: { prompt: string }) => {
      const ids = [...opts.prompt.matchAll(/^(t\d+) \|/gm)].map((m) => m[1]!);
      return ids.map((id) => ({ id, bucket: "wants", category_id: null, confidence: 0.9 }));
    });

    const written = await mapUnmappedToBuckets(env, "user-1", [
      {
        id: "t0", merchant: "Whole Foods", amountCents: 5000,
        pfcPrimary: "FOOD_AND_DRINK", pfcDetailed: "FOOD_AND_DRINK_GROCERIES", pfcConfidence: "VERY_HIGH",
      },
      { id: "t1", merchant: "Random Store", amountCents: 2000 },
    ]);

    expect(written).toBe(2); // t0 via pfc, t1 via AI
    expect(mockRunMappingBatch).toHaveBeenCalledTimes(1);
    const [, opts] = mockRunMappingBatch.mock.calls[0] as [unknown, { prompt: string }];
    expect(opts.prompt).not.toMatch(/^t0 \|/m);
    expect(opts.prompt).toMatch(/^t1 \|/m);
  });

  it("runs the pre-AI pass even for AI-opted-out users (no model involved)", async () => {
    jest.requireMock("@/lib/ai/opt-out").isAiOptedOut.mockResolvedValue(true);

    const written = await mapUnmappedToBuckets(env, "user-1", [
      {
        id: "t0", merchant: "Whole Foods", amountCents: 5000,
        pfcPrimary: "FOOD_AND_DRINK", pfcDetailed: "FOOD_AND_DRINK_GROCERIES", pfcConfidence: "VERY_HIGH",
      },
    ]);

    expect(written).toBe(1);
    expect(mockRunMappingBatch).not.toHaveBeenCalled();
  });
});
