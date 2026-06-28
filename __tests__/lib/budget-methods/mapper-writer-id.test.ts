/**
 * End-to-end owner/writer split through the lazy mapper (the core of the
 * 2026-06-28 household-aware budget methods change), via the envelope mapper as
 * the representative — zero-based / 50-30-20 / custom share the same structure.
 *
 * When a household PARTNER's own-account transactions are mapped into the
 * OWNER's buckets, the pipeline must:
 *   - read the BUCKETS, learned RULES and LINKS under the budget OWNER,
 *   - check the AI opt-out under the TRANSACTION owner (their consent governs
 *     their own transactions),
 *   - WRITE the mapping row under the TRANSACTION owner (writerId) so the
 *     per-member spend read — keyed on (user_id, transaction_id) — finds it,
 *   - keep bucket→goal/debt auto-apply OWNER-scoped (v1).
 */

import type { CompoundEnv } from "@/lib/db/env";

jest.mock("@/lib/log", () => ({
  logger: { child: () => ({ error: () => {}, warn: () => {}, info: () => {}, debug: () => {} }) },
}));
jest.mock("@/lib/ai/budget", () => ({
  aiBudgetExhausted: jest.fn().mockResolvedValue(false),
  recordAiCalls:     jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/budget-methods/categorize-shared", () => ({
  runMappingBatch: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/analytics/events", () => ({ trackEvent: jest.fn() }));
jest.mock("@/lib/budget-methods/mapping", () => ({
  refreshTransactionEmbeddings: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/budget-methods/merchant-automap", () => ({
  partitionAbstained: jest.fn(async (_e: unknown, _u: string, txns: unknown[]) => ({
    autoMappable: txns, abstained: [],
  })),
}));

const mockIsAiOptedOut = jest.fn().mockResolvedValue(true); // skip the AI batch
jest.mock("@/lib/ai/opt-out", () => ({ isAiOptedOut: (...a: unknown[]) => mockIsAiOptedOut(...a) }));

const mockApplyMappingRules = jest.fn().mockResolvedValue([{ transactionId: "t0", targetId: "e1" }]);
jest.mock("@/lib/budget-methods/mapping-rules", () => ({
  applyMappingRules: (...a: unknown[]) => mockApplyMappingRules(...a),
}));

const mockApplyCategoryLinks = jest.fn().mockResolvedValue([]);
jest.mock("@/lib/budget-methods/category-links", () => ({
  applyCategoryLinks: (...a: unknown[]) => mockApplyCategoryLinks(...a),
}));

const mockApplyBucketLinks = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/budget-methods/target-links", () => ({
  applyBucketLinksForNewMappings: (...a: unknown[]) => mockApplyBucketLinks(...a),
}));

const mockDbListEnvelopes = jest.fn().mockResolvedValue([{ id: "e1", name: "Groceries" }]);
const mockDbInsert = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/budget-methods/envelope/setup", () => ({
  dbListEnvelopes:            (...a: unknown[]) => mockDbListEnvelopes(...a),
  dbInsertAiEnvelopeMappings: (...a: unknown[]) => mockDbInsert(...a),
}));

import { mapUnmappedTransactions } from "@/lib/budget-methods/envelope/categorize";

const env = { DB_CORE: {} } as unknown as CompoundEnv;
const OWNER = "OWNER";
const PARTNER = "PARTNER";

beforeEach(() => jest.clearAllMocks());

describe("mapUnmappedTransactions — owner buckets, writer-stamped rows", () => {
  it("reads under the owner, writes under the transaction owner", async () => {
    const unmapped = [
      { id: "t0", merchant: "M0", amountCents: 1000, date: "2026-06-01" },
      { id: "t1", merchant: "M1", amountCents: 2000, date: "2026-06-02" },
    ];
    await mapUnmappedTransactions(env, OWNER, unmapped, PARTNER);

    // Buckets read under the OWNER.
    expect(mockDbListEnvelopes).toHaveBeenCalledWith(env.DB_CORE, OWNER);

    // Learned rules + links read under the OWNER, with the PARTNER threaded as
    // the transaction owner (last arg) for the ledger read.
    expect(mockApplyMappingRules).toHaveBeenCalledWith(
      env, OWNER, "envelope", expect.anything(), expect.anything(), PARTNER,
    );
    expect(mockApplyCategoryLinks).toHaveBeenCalledWith(
      env, OWNER, "envelope", expect.anything(), expect.anything(), PARTNER,
    );

    // The deterministic rule match is WRITTEN under the PARTNER (writerId).
    expect(mockDbInsert).toHaveBeenCalledWith(
      env.DB_CORE, PARTNER,
      [{ transactionId: "t0", envelopeId: "e1" }],
      "rule",
    );

    // AI opt-out is the PARTNER's call (their transactions).
    expect(mockIsAiOptedOut).toHaveBeenCalledWith(PARTNER, env);

    // Goal/debt auto-apply stays OWNER-scoped (v1 limitation).
    expect(mockApplyBucketLinks).toHaveBeenCalledWith(
      env, env.DB_CORE, OWNER, "envelope", expect.anything(),
    );
  });

  it("defaults writerId to the owner for a solo user (unchanged behavior)", async () => {
    await mapUnmappedTransactions(env, OWNER, [
      { id: "t0", merchant: "M0", amountCents: 1000, date: "2026-06-01" },
    ]);
    // No writerId → the row is written under the owner.
    expect(mockDbInsert).toHaveBeenCalledWith(
      env.DB_CORE, OWNER, [{ transactionId: "t0", envelopeId: "e1" }], "rule",
    );
    expect(mockIsAiOptedOut).not.toHaveBeenCalled(); // single txn fully claimed by the rule
  });
});
