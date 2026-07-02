/**
 * AI-2 (docs/production-readiness-audit-2026-07-01.md, Medium):
 * "Zero test coverage for lib/ai/embeddings.ts, the file the spec calls the
 * only tenant boundary. searchTransactions's userId $eq/$in filter is the
 * sole isolation in Vectorize ('no row-level security — the filter is the
 * only thing separating users') yet has no regression test; a future
 * ||-for-&& slip ships undetected."
 *
 * These tests call the REAL exported functions from lib/ai/embeddings.ts
 * (not a text grep over the source) against a mocked VECTORIZE + AI + D1
 * env, and assert on the actual arguments those mocks were invoked with —
 * i.e. they are behavioral: a regression that dropped the userId filter, or
 * stopped stamping userId into upsert metadata, or stopped consulting the
 * opt-out list, would fail these tests exactly the way it would fail in
 * production, not just fail to match a hoped-for source string.
 *
 * lib/ai/opt-out.ts (filterAiOptedOut) is imported for real too — it's a
 * stable module (not in this session's in-flux list) and opt-out.ts's own
 * test suite (__tests__/lib/ai/opt-out.test.ts) already exercises it in
 * isolation with the same hand-rolled D1 stub pattern used here, so
 * exercising it again through embeddings.ts proves the two modules are
 * actually wired together, not just each independently correct.
 */
import {
  upsertTransactionEmbeddings,
  deleteTransactionEmbeddings,
  searchTransactions,
  generateEmbedding,
  type TransactionEmbeddingInput,
} from "@/lib/ai/embeddings";

// ── Minimal D1 stub for the ai_opt_out column filterAiOptedOut reads ────────
// Mirrors the pattern in __tests__/lib/ai/opt-out.test.ts (that file's own
// suite already covers isAiOptedOut/filterAiOptedOut in isolation; this
// reuses the same shape so embeddings.ts's *wiring* to it is what's under
// test here, not opt-out.ts's internals again).
function makeCoreDb(optedOutUserIds: Set<string>) {
  const prepare = jest.fn((sql: string) => ({
    bind: (...args: unknown[]) => {
      const userId = String(args[0]);
      return {
        first: () =>
          Promise.resolve(
            sql.includes("ai_opt_out")
              ? { ai_opt_out: optedOutUserIds.has(userId) ? 1 : 0 }
              : null,
          ),
      };
    },
  }));
  return { prepare };
}

function makeEnv(opts: {
  optedOutUserIds?: Set<string>;
  /** One 768-dim vector returned per call to AI.run for `{text:[...]}` input.
   *  Keyed by call index so multiple embed calls in one test can differ. */
  embeddingVectors?: number[][];
  vectorizeMatches?: { matches: unknown[]; count: number };
} = {}) {
  const embeddingVectors = opts.embeddingVectors ?? [new Array(768).fill(0.1)];
  let aiCallCount = 0;

  const aiRun = jest.fn(async (_model: string, input: { text: string[] }) => {
    // generateEmbedding calls with a single-element text array; generateEmbeddings
    // batches — return one vector per input text, cycling through the fixture.
    const data = input.text.map(() => {
      const vec = embeddingVectors[aiCallCount % embeddingVectors.length]!;
      aiCallCount++;
      return vec;
    });
    return { data };
  });

  const vectorizeUpsert = jest.fn().mockResolvedValue({ mutationId: "test-mutation" });
  const vectorizeQuery = jest.fn().mockResolvedValue(opts.vectorizeMatches ?? { matches: [], count: 0 });
  const vectorizeDeleteByIds = jest.fn().mockResolvedValue({ mutationId: "test-delete" });

  const env = {
    AI: { run: aiRun },
    VECTORIZE: {
      upsert: vectorizeUpsert,
      query: vectorizeQuery,
      deleteByIds: vectorizeDeleteByIds,
    },
    DB_CORE: makeCoreDb(opts.optedOutUserIds ?? new Set()),
    // KV_CACHE omitted — filterAiOptedOut/isAiOptedOut tolerate a missing
    // KV_CACHE (uncached D1 read; confirmed in opt-out.ts's own env type
    // and exercised by opt-out.test.ts's "works without KV_CACHE" case).
  };
  return { env, aiRun, vectorizeUpsert, vectorizeQuery, vectorizeDeleteByIds };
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

describe("searchTransactions — the sole Vectorize tenant boundary", () => {
  it("a single-user query carries a userId $eq filter (never a bare/unfiltered query)", async () => {
    const { env, vectorizeQuery } = makeEnv();
    await searchTransactions("coffee", "user-1", env as never);

    expect(vectorizeQuery).toHaveBeenCalledTimes(1);
    const [, options] = vectorizeQuery.mock.calls[0]!;
    expect(options.filter).toEqual({ userId: { $eq: "user-1" } });
  });

  it("a household (multi-user) query carries a userId $in filter with every id", async () => {
    const { env, vectorizeQuery } = makeEnv();
    await searchTransactions("coffee", ["user-1", "user-2"], env as never);

    expect(vectorizeQuery).toHaveBeenCalledTimes(1);
    const [, options] = vectorizeQuery.mock.calls[0]!;
    expect(options.filter).toEqual({ userId: { $in: ["user-1", "user-2"] } });
  });

  it("a method-scoped query issues TWO queries, and BOTH carry the userId filter", async () => {
    // The method-scoped path is the one most likely to regress: it's an
    // extra code path (opts.method set) that builds a second, DIFFERENT
    // filter object — exactly where a copy-paste slip could drop the userId
    // clause on one of the two queries while leaving the other correct.
    const { env, vectorizeQuery } = makeEnv();
    await searchTransactions("rent", "user-1", env as never, { method: "envelope" as never });

    expect(vectorizeQuery).toHaveBeenCalledTimes(2);
    const [, primaryOptions] = vectorizeQuery.mock.calls[0]!;
    const [, fallbackOptions] = vectorizeQuery.mock.calls[1]!;

    // Primary: method-scoped AND userId-scoped.
    expect(primaryOptions.filter).toEqual({
      userId: { $eq: "user-1" },
      budgetMethod: { $eq: "envelope" },
    });
    // Secondary (unmapped-vector fallback): still userId-scoped — this is
    // the exact assertion an `||`-for-`&&` slip (audit's own hypothetical)
    // would break, since a broken boolean could make the fallback query
    // drop its filter object entirely rather than just omit budgetMethod.
    expect(fallbackOptions.filter).toEqual({ userId: { $eq: "user-1" } });
  });

  it("throws rather than querying when no userId is provided (empty array)", async () => {
    const { env, vectorizeQuery } = makeEnv();
    await expect(searchTransactions("coffee", [], env as never)).rejects.toThrow(/userIds is required/);
    expect(vectorizeQuery).not.toHaveBeenCalled();
  });

  it("throws rather than querying when any id in a household list is falsy", async () => {
    // A blank/undefined id slipping into the array (e.g. a partner record
    // with no linked user_id yet) must fail loud, not silently produce a
    // filter with an empty-string/undefined member.
    const { env, vectorizeQuery } = makeEnv();
    await expect(searchTransactions("coffee", ["user-1", ""], env as never)).rejects.toThrow(/userIds is required/);
    expect(vectorizeQuery).not.toHaveBeenCalled();
  });

  it("opted-out user ids are dropped BEFORE the query runs — a fully-opted-out scope never calls Vectorize", async () => {
    const { env, vectorizeQuery } = makeEnv({ optedOutUserIds: new Set(["user-1"]) });
    const hits = await searchTransactions("coffee", "user-1", env as never);
    expect(hits).toEqual([]);
    expect(vectorizeQuery).not.toHaveBeenCalled(); // never reaches the vector index at all
  });

  it("in a household query, an opted-out member is excluded from the $in filter — not the whole search", async () => {
    // Three-person household so two ids remain after filtering — big enough
    // to keep exercising the $in branch (searchTransactions switches to the
    // cheaper $eq once only one id is left, which the next test covers).
    const { env, vectorizeQuery } = makeEnv({ optedOutUserIds: new Set(["user-2"]) });
    await searchTransactions("coffee", ["user-1", "user-2", "user-3"], env as never);

    expect(vectorizeQuery).toHaveBeenCalledTimes(1);
    const [, options] = vectorizeQuery.mock.calls[0]!;
    // user-2 opted out — must be absent from the $in list; user-1/user-3 still search.
    expect(options.filter).toEqual({ userId: { $in: ["user-1", "user-3"] } });
  });

  it("when opt-out filtering leaves exactly one id, the query correctly downgrades to $eq (not a stale/empty $in)", async () => {
    // searchTransactions uses the cheaper $eq form once only one id remains
    // in scope — asserting this explicitly so a future refactor of the
    // eq-vs-in branch can't silently regress to an empty or malformed $in.
    const { env, vectorizeQuery } = makeEnv({ optedOutUserIds: new Set(["user-2"]) });
    await searchTransactions("coffee", ["user-1", "user-2"], env as never);

    expect(vectorizeQuery).toHaveBeenCalledTimes(1);
    const [, options] = vectorizeQuery.mock.calls[0]!;
    expect(options.filter).toEqual({ userId: { $eq: "user-1" } });
  });

  it("an empty/whitespace query short-circuits before any embedding or Vectorize call", async () => {
    const { env, aiRun, vectorizeQuery } = makeEnv();
    const hits = await searchTransactions("   ", "user-1", env as never);
    expect(hits).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled();
    expect(vectorizeQuery).not.toHaveBeenCalled();
  });

  it("maps Vectorize matches into TransactionSearchHit, filtering out non-transaction types", async () => {
    const { env } = makeEnv({
      vectorizeMatches: {
        count: 2,
        matches: [
          {
            id: "txn-a",
            score: 0.9,
            metadata: {
              userId: "user-1",
              type: "transaction",
              merchant: "Trader Joe's",
              category: "Groceries",
              amount: -45.1,
              date: "2026-06-01",
            },
          },
          {
            // A Sanity blog-post vector that happens to share the index —
            // the userId filter should already exclude it server-side, but
            // the type guard is defense-in-depth; it must be dropped here too.
            id: "blog-post-1",
            score: 0.95,
            metadata: { type: "blog_post", title: "5 budgeting tips" },
          },
        ],
      },
    });
    const hits = await searchTransactions("groceries", "user-1", env as never);
    expect(hits).toEqual([
      {
        transactionId: "txn-a",
        score: 0.9,
        merchant: "Trader Joe's",
        category: "Groceries",
        amount: -45.1,
        date: "2026-06-01",
        budgetMethod: null,
        bucketOrCategory: null,
      },
    ]);
  });
});

describe("upsertTransactionEmbeddings — writes stamp userId into Vectorize metadata", () => {
  it("stamps userId (and type:'transaction') into every upserted vector's metadata", async () => {
    const { env, vectorizeUpsert } = makeEnv();
    await upsertTransactionEmbeddings([makeTxnInput({ userId: "user-1", transactionId: "txn-1" })], env as never);

    expect(vectorizeUpsert).toHaveBeenCalledTimes(1);
    const [vectors] = vectorizeUpsert.mock.calls[0]!;
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toMatchObject({
      id: "txn-1",
      metadata: expect.objectContaining({ userId: "user-1", type: "transaction" }),
    });
  });

  it("a mixed batch stamps EACH row with its OWN userId, never leaking one user's id onto another's row", async () => {
    const { env, vectorizeUpsert } = makeEnv({
      embeddingVectors: [new Array(768).fill(0.1), new Array(768).fill(0.2)],
    });
    await upsertTransactionEmbeddings(
      [
        makeTxnInput({ userId: "user-1", transactionId: "txn-1", merchant: "Costco" }),
        makeTxnInput({ userId: "user-2", transactionId: "txn-2", merchant: "Target" }),
      ],
      env as never,
    );

    const [vectors] = vectorizeUpsert.mock.calls[0]!;
    const byId = Object.fromEntries(vectors.map((v: { id: string; metadata: { userId: string } }) => [v.id, v.metadata.userId]));
    expect(byId).toEqual({ "txn-1": "user-1", "txn-2": "user-2" });
  });

  it("drops an opted-out user's rows from the batch entirely — they are never embedded or upserted", async () => {
    const { env, vectorizeUpsert, aiRun } = makeEnv({ optedOutUserIds: new Set(["user-2"]) });
    await upsertTransactionEmbeddings(
      [
        makeTxnInput({ userId: "user-1", transactionId: "txn-1" }),
        makeTxnInput({ userId: "user-2", transactionId: "txn-2" }), // opted out
      ],
      env as never,
    );

    const [vectors] = vectorizeUpsert.mock.calls[0]!;
    expect(vectors.map((v: { id: string }) => v.id)).toEqual(["txn-1"]);
    // Confirms the opt-out check happens BEFORE the embed call for the
    // dropped row too — only 1 text should have been sent to the model,
    // not 2 (the opted-out merchant name is never even sent to the model).
    const [, embedInput] = aiRun.mock.calls[0]!;
    expect(embedInput.text).toHaveLength(1);
  });

  it("when EVERY user in the batch is opted out, no embedding call and no upsert happen at all", async () => {
    const { env, vectorizeUpsert, aiRun } = makeEnv({ optedOutUserIds: new Set(["user-1"]) });
    await upsertTransactionEmbeddings([makeTxnInput({ userId: "user-1" })], env as never);
    expect(aiRun).not.toHaveBeenCalled();
    expect(vectorizeUpsert).not.toHaveBeenCalled();
  });

  it("an empty input array is a no-op — no AI call, no Vectorize call", async () => {
    const { env, vectorizeUpsert, aiRun } = makeEnv();
    await upsertTransactionEmbeddings([], env as never);
    expect(aiRun).not.toHaveBeenCalled();
    expect(vectorizeUpsert).not.toHaveBeenCalled();
  });

  it("omits budgetMethod/bucketOrCategory/methodSpecificId from metadata when null (Vectorize rejects null values)", async () => {
    const { env, vectorizeUpsert } = makeEnv();
    await upsertTransactionEmbeddings(
      [makeTxnInput({ budgetMethod: null, bucketOrCategory: null, methodSpecificId: null })],
      env as never,
    );
    const [vectors] = vectorizeUpsert.mock.calls[0]!;
    const metadata = vectors[0].metadata;
    expect(metadata).not.toHaveProperty("budgetMethod");
    expect(metadata).not.toHaveProperty("bucketOrCategory");
    expect(metadata).not.toHaveProperty("methodSpecificId");
  });

  it("includes budgetMethod/bucketOrCategory/methodSpecificId in metadata when set", async () => {
    const { env, vectorizeUpsert } = makeEnv();
    await upsertTransactionEmbeddings(
      [
        makeTxnInput({
          budgetMethod: "envelope" as never,
          bucketOrCategory: "Groceries envelope",
          methodSpecificId: "envelope-abc123",
        }),
      ],
      env as never,
    );
    const [vectors] = vectorizeUpsert.mock.calls[0]!;
    expect(vectors[0].metadata).toMatchObject({
      budgetMethod: "envelope",
      bucketOrCategory: "Groceries envelope",
      methodSpecificId: "envelope-abc123",
    });
  });
});

describe("deleteTransactionEmbeddings", () => {
  it("passes the transaction ids straight through to VECTORIZE.deleteByIds", async () => {
    const { env, vectorizeDeleteByIds } = makeEnv();
    await deleteTransactionEmbeddings(["txn-1", "txn-2"], env as never);
    expect(vectorizeDeleteByIds).toHaveBeenCalledWith(["txn-1", "txn-2"]);
  });

  it("is a no-op (never calls Vectorize) for an empty id list", async () => {
    const { env, vectorizeDeleteByIds } = makeEnv();
    await deleteTransactionEmbeddings([], env as never);
    expect(vectorizeDeleteByIds).not.toHaveBeenCalled();
  });

  // Vectorize rejects deleteByIds payloads over 100 ids with
  // VECTOR_DELETE_ERROR 40007 ("too many ids in payload; max id count is
  // 100") — the 2026-07-02 prod incident was a Plaid sync passing 114 removed
  // ids in one call. Every call the helper emits must stay ≤ the cap, with
  // no id dropped or duplicated across chunks.
  it("chunks deletes to Vectorize's 100-id per-call cap (114 ids → 100 + 14)", async () => {
    const { env, vectorizeDeleteByIds } = makeEnv();
    const ids = Array.from({ length: 114 }, (_, i) => `txn-${i}`);
    await deleteTransactionEmbeddings(ids, env as never);
    expect(vectorizeDeleteByIds).toHaveBeenCalledTimes(2);
    const sizes = vectorizeDeleteByIds.mock.calls.map((c) => (c[0] as string[]).length);
    expect(sizes).toEqual([100, 14]);
    expect(vectorizeDeleteByIds.mock.calls.flatMap((c) => c[0] as string[])).toEqual(ids);
  });

  it("keeps an exactly-100-id delete in a single call", async () => {
    const { env, vectorizeDeleteByIds } = makeEnv();
    const ids = Array.from({ length: 100 }, (_, i) => `txn-${i}`);
    await deleteTransactionEmbeddings(ids, env as never);
    expect(vectorizeDeleteByIds).toHaveBeenCalledTimes(1);
  });
});

describe("generateEmbedding — the underlying model call every embed path shares", () => {
  it("returns the 768-dim vector from env.AI.run's response", async () => {
    const vector = new Array(768).fill(0.42);
    const { env } = makeEnv({ embeddingVectors: [vector] });
    const result = await generateEmbedding("some query text", env as never);
    expect(result).toEqual(vector);
  });

  it("throws if the model returns a vector of the wrong dimensionality", async () => {
    const env = {
      AI: { run: jest.fn().mockResolvedValue({ data: [[0.1, 0.2, 0.3]] }) }, // only 3 dims, not 768
      VECTORIZE: {},
      DB_CORE: makeCoreDb(new Set()),
    };
    await expect(generateEmbedding("text", env as never)).rejects.toThrow(/768-dim/);
  });
});
