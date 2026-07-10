/**
 * ai-embed fix (fix-plan finding #24): the two transaction embedding paths in
 * lib/ai/embeddings.ts — searchTransactions -> generateEmbedding and
 * upsertTransactionEmbeddings -> generateEmbeddings — must now run under the
 * global daily AI-call breaker (lib/ai/budget.ts) and upsert must honor a
 * per-sync volume cap, mirroring lib/ai/categorize.ts's cost guards
 * (specs/ai-features.md "Cost guards are layered and fail OPEN").
 *
 * These call the REAL exported functions against a mocked VECTORIZE + AI + D1
 * + KV env and assert on the actual mock invocations — a regression that
 * dropped the breaker check, the per-sync cap, or the recordAiCalls counting
 * would fail here the way it would in production. The breaker itself
 * (aiBudgetExhausted / recordAiCalls) is imported for real: this proves the
 * two modules are wired together, not just each independently correct.
 *
 * The GLOBAL counter the breaker reads/writes moved off KV onto the D1
 * ops_counters table (perf audit 2026-07-10 — lib/ops-counters.ts), so the
 * DB_CORE stub below simulates that row; KV_CACHE stays in the env (opt-out
 * caching still reads it, falling through to D1 on a miss) but no longer
 * drives the breaker.
 *
 * The existing __tests__/lib/ai/embeddings.test.ts covers the tenant-boundary
 * (userId filter) + opt-out behavior with a KV-less env (breaker fails open,
 * so those tests are unaffected). This file adds the KV-present budget cases.
 */
import {
  upsertTransactionEmbeddings,
  searchTransactions,
  type TransactionEmbeddingInput,
} from "@/lib/ai/embeddings";

// ── D1 stub combining (a) the ai_opt_out column filterAiOptedOut reads
//    (nobody opted out here) and (b) the ops_counters row the GLOBAL AI-call
//    breaker reads/writes (lib/ai/budget.ts / lib/ops-counters.ts).
//    Distinguishes by inspecting the prepared SQL text, same technique the
//    original ai_opt_out-only stub used. `dailyCount` seeds what the
//    breaker's SELECT sees; every INSERT (bumpOpsCounter's atomic UPSERT) is
//    captured in `runCalls` so a test can assert what was recorded. ─────────
function makeCoreDb(opts: { dailyCount?: number } = {}) {
  const runCalls: Array<{ sql: string; binds: unknown[] }> = [];
  const prepare = jest.fn((sql: string) => ({
    bind: (...binds: unknown[]) => ({
      first: () => {
        if (sql.includes("ai_opt_out")) return Promise.resolve({ ai_opt_out: 0 });
        if (sql.includes("ops_counters")) return Promise.resolve({ count: opts.dailyCount ?? 0 });
        return Promise.resolve(null);
      },
      run: () => {
        runCalls.push({ sql, binds });
        return Promise.resolve({ success: true, meta: { changes: 1 } });
      },
    }),
  }));
  return { db: { prepare }, runCalls };
}

// ── Inert KV stub. The breaker's GLOBAL counter no longer lives in KV, but
//    isAiOptedOut still reads/writes a KV cache before falling through to
//    D1 (lib/ai/opt-out.ts) — `get` returns null so every check falls
//    through to the D1 stub above, exactly like the pre-D1-migration tests
//    that ran with dailyCount seeded straight into KV. ──────────────────────
function makeInertKv() {
  return {
    get: jest.fn(async () => null),
    put: jest.fn(async () => {}),
    delete: jest.fn(async () => {}),
  };
}

/** Extracts the `by` (increment) argument bumpOpsCounter bound for every
 *  ops_counters UPSERT — `.bind(counterKey, by, updatedAtIso)`, so index 1. */
function opsCounterBumps(runCalls: Array<{ sql: string; binds: unknown[] }>): number[] {
  return runCalls
    .filter((c) => c.sql.includes("INSERT INTO ops_counters"))
    .map((c) => c.binds[1] as number);
}

function makeEnv(opts: { dailyCount?: number } = {}) {
  const { db, runCalls } = makeCoreDb(opts);
  const aiRun = jest.fn(async (_model: string, input: { text: string[] }) => ({
    data: input.text.map(() => new Array(768).fill(0.1)),
  }));
  const vectorizeUpsert = jest.fn().mockResolvedValue({ mutationId: "m" });
  const vectorizeQuery = jest.fn().mockResolvedValue({ matches: [], count: 0 });
  const env = {
    AI: { run: aiRun },
    VECTORIZE: { upsert: vectorizeUpsert, query: vectorizeQuery, deleteByIds: jest.fn() },
    DB_CORE: db,
    KV_CACHE: makeInertKv(),
  };
  return { env, aiRun, vectorizeUpsert, vectorizeQuery, runCalls };
}

function makeTxnInput(overrides: Partial<TransactionEmbeddingInput> = {}): TransactionEmbeddingInput {
  return {
    transactionId: "txn-1",
    userId: "user-1",
    merchant: "Whole Foods",
    category: "Groceries",
    amount: -84.32,
    date: "2026-06-15",
    budgetMethod: null,
    bucketOrCategory: null,
    methodSpecificId: null,
    ...overrides,
  };
}

// A daily count far above any sane AI_DAILY_CALL_CAP (default 10k) → breaker
// reads as exhausted regardless of the env override.
const EXHAUSTED = 1_000_000_000;

describe("upsertTransactionEmbeddings — global daily AI breaker", () => {
  it("skips embedding AND upsert when the daily breaker is tripped (fail-safe, no throw)", async () => {
    const { env, aiRun, vectorizeUpsert } = makeEnv({ dailyCount: EXHAUSTED });
    // Best-effort contract: returns cleanly (callers fire-and-forget), never throws.
    await expect(
      upsertTransactionEmbeddings([makeTxnInput()], env as never),
    ).resolves.toBeUndefined();
    expect(aiRun).not.toHaveBeenCalled();
    expect(vectorizeUpsert).not.toHaveBeenCalled();
  });

  it("records one model call per EMBED_BATCH against the daily counter before firing", async () => {
    // 150 inputs → 2 batches of ≤100 → one recordAiCalls(2) before the fan-out.
    const { env, aiRun, vectorizeUpsert, runCalls } = makeEnv({ dailyCount: 0 });
    const inputs = Array.from({ length: 150 }, (_, i) =>
      makeTxnInput({ transactionId: `txn-${i}`, userId: "user-1" }),
    );
    await upsertTransactionEmbeddings(inputs, env as never);

    expect(aiRun).toHaveBeenCalledTimes(2); // 100 + 50
    expect(vectorizeUpsert).toHaveBeenCalledTimes(1);
    expect(opsCounterBumps(runCalls)).toEqual([2]); // ceil(150/100) recorded once, atomically
  });
});

describe("upsertTransactionEmbeddings — per-sync volume cap", () => {
  const KEY = "AI_EMBED_MAX_PER_SYNC";
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env[KEY];
  });
  afterEach(() => {
    if (prev === undefined) delete process.env[KEY];
    else process.env[KEY] = prev;
  });

  it("caps the embedded set at AI_EMBED_MAX_PER_SYNC, leaving the tail un-embedded", async () => {
    process.env[KEY] = "2";
    const { env, aiRun, vectorizeUpsert } = makeEnv({ dailyCount: 0 });
    const inputs = [
      makeTxnInput({ transactionId: "txn-1" }),
      makeTxnInput({ transactionId: "txn-2" }),
      makeTxnInput({ transactionId: "txn-3" }), // beyond the cap of 2
    ];
    await upsertTransactionEmbeddings(inputs, env as never);

    // Only the first 2 texts reach the model; only 2 vectors are upserted.
    expect(aiRun).toHaveBeenCalledTimes(1);
    const [, embedInput] = aiRun.mock.calls[0]!;
    expect((embedInput as { text: string[] }).text).toHaveLength(2);
    const [vectors] = vectorizeUpsert.mock.calls[0]! as [Array<{ id: string }>];
    expect(vectors.map((v) => v.id)).toEqual(["txn-1", "txn-2"]);
  });

  it("does not cap when the batch is within the ceiling", async () => {
    process.env[KEY] = "10";
    const { env, vectorizeUpsert } = makeEnv({ dailyCount: 0 });
    const inputs = Array.from({ length: 3 }, (_, i) =>
      makeTxnInput({ transactionId: `txn-${i}` }),
    );
    await upsertTransactionEmbeddings(inputs, env as never);
    const [vectors] = vectorizeUpsert.mock.calls[0]! as [Array<{ id: string }>];
    expect(vectors).toHaveLength(3);
  });
});

describe("searchTransactions — global daily AI breaker", () => {
  it("returns [] and never embeds or queries Vectorize when the breaker is tripped", async () => {
    const { env, aiRun, vectorizeQuery } = makeEnv({ dailyCount: EXHAUSTED });
    const hits = await searchTransactions("coffee", "user-1", env as never);
    expect(hits).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled(); // no query embedding
    expect(vectorizeQuery).not.toHaveBeenCalled();
  });

  it("records one model call for the query embedding when the breaker is open", async () => {
    const { env, aiRun, vectorizeQuery, runCalls } = makeEnv({ dailyCount: 0 });
    await searchTransactions("coffee", "user-1", env as never);
    expect(aiRun).toHaveBeenCalledTimes(1);
    expect(vectorizeQuery).toHaveBeenCalledTimes(1);
    expect(opsCounterBumps(runCalls)).toEqual([1]);
  });
});
