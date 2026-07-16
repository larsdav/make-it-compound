/**
 * Workers-AI cost fix (2026-07-16): Sanity fires the publish webhook on
 * EVERY create/update, including metadata-only edits and no-op republishes.
 * Before this fix, `indexSanityContent` re-embedded every chunk of a
 * document on every single publish regardless of whether anything indexed
 * actually changed.
 *
 * These tests exercise the REAL `indexSanityContent`/`deleteSanityContent`
 * against a mocked AI/Vectorize/KV env and assert on the actual model +
 * Vectorize call counts — a regression that stopped consulting the stored
 * hash (or stopped storing a new one) would re-introduce full-cost
 * re-embedding on every publish, which is exactly what these tests catch.
 *
 * Also covers the sibling fix in the same file: the content reranker call
 * in `searchContent` previously bypassed the AI Gateway (a raw
 * `env.AI.run.bind` with no gateway opts) — every other `ai.run` call site
 * tags itself via `aiRunGatewayOpts` for cost/analytics visibility.
 */

import {
  indexSanityContent,
  deleteSanityContent,
  searchContent,
  type ContentEmbeddingInput,
} from "@/lib/ai/embeddings";

function makeEnv() {
  // AI.run is shared by the embedding path (`{text: [...]}` input) and the
  // reranker path (`{query, contexts}` input) — branch on shape like the
  // real Workers AI binding would dispatch by model.
  const aiRun = jest.fn(async (_model: string, input: Record<string, unknown>) => {
    if (Array.isArray(input.text)) {
      return { data: (input.text as string[]).map(() => new Array(768).fill(0.1)) };
    }
    if (typeof input.query === "string") {
      const contexts = (input.contexts as unknown[]) ?? [];
      return { response: contexts.map((_, i) => ({ id: i, score: 1 - i * 0.01 })) };
    }
    return {};
  });

  const upsert = jest.fn().mockResolvedValue({ mutationId: "m" });
  const deleteByIds = jest.fn().mockResolvedValue({ mutationId: "d" });
  const query = jest.fn().mockResolvedValue({ matches: [] });

  // Minimal real KV semantics (get/put/delete backed by a Map) so the
  // hash-compare logic is exercised exactly like the real binding, not just
  // asserted against mock call args.
  const kvStore = new Map<string, string>();
  const kvGet = jest.fn((key: string) => Promise.resolve(kvStore.get(key) ?? null));
  const kvPut = jest.fn((key: string, value: string) => {
    kvStore.set(key, value);
    return Promise.resolve();
  });
  const kvDelete = jest.fn((key: string) => {
    kvStore.delete(key);
    return Promise.resolve();
  });

  const env = {
    AI: { run: aiRun },
    VECTORIZE_CONTENT: { upsert, query, deleteByIds },
    KV_CACHE: { get: kvGet, put: kvPut, delete: kvDelete },
    // DB_CORE intentionally omitted — aiBudgetExhausted/recordAiCalls both
    // fail open (not exhausted, no-op record) without it, per lib/ai/budget.ts.
  };
  return { env, aiRun, upsert, deleteByIds, query, kvGet, kvPut, kvDelete, kvStore };
}

function makeInput(overrides: Partial<ContentEmbeddingInput> = {}): ContentEmbeddingInput {
  return {
    documentId: "doc-1",
    type: "blog_post",
    title: "Envelope budgeting explained",
    body: "Envelope budgeting is a method where each dollar gets a job before the month starts.",
    tags: ["budgeting"],
    slug: "envelope-budgeting-explained",
    isPremium: false,
    tier: "free",
    ...overrides,
  };
}

describe("indexSanityContent — publish-hash skip", () => {
  it("the FIRST publish of a document always indexes (no stored hash yet)", async () => {
    const { env, aiRun, upsert } = makeEnv();
    await indexSanityContent(makeInput(), env as never);
    expect(aiRun).toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("a REPUBLISH with IDENTICAL content skips embedding and the Vectorize write entirely", async () => {
    const { env, aiRun, upsert, deleteByIds } = makeEnv();
    await indexSanityContent(makeInput(), env as never);
    aiRun.mockClear();
    upsert.mockClear();
    deleteByIds.mockClear();

    await indexSanityContent(makeInput(), env as never); // same input, no-op republish
    expect(aiRun).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(deleteByIds).not.toHaveBeenCalled();
  });

  it("a CONTENT change (body edited) re-embeds even though other fields are identical", async () => {
    const { env, aiRun, upsert } = makeEnv();
    await indexSanityContent(makeInput(), env as never);
    aiRun.mockClear();
    upsert.mockClear();

    await indexSanityContent(makeInput({ body: "A completely different body about investing instead." }), env as never);
    expect(aiRun).toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["title", { title: "A totally new title" }],
    ["isPremium", { isPremium: true }],
    ["tier", { tier: "subscriber" as const }],
    ["slug", { slug: "a-new-slug" }],
    ["tags", { tags: ["budgeting", "new-tag"] }],
  ])("a METADATA-only change (%s) still re-embeds — Vectorize can't do metadata-only updates", async (_label, overrides) => {
    const { env, aiRun, upsert } = makeEnv();
    await indexSanityContent(makeInput(), env as never);
    aiRun.mockClear();
    upsert.mockClear();

    await indexSanityContent(makeInput(overrides), env as never);
    expect(aiRun).toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("stores the new hash only AFTER a successful upsert (not before)", async () => {
    const { env, upsert, kvStore } = makeEnv();
    upsert.mockRejectedValueOnce(new Error("Vectorize is down"));
    await expect(indexSanityContent(makeInput(), env as never)).rejects.toThrow(/Vectorize is down/);
    // No hash stored — a failed run must not be mistaken for "already indexed"
    // on the next retry.
    expect(kvStore.get("sanity_index_hash:doc-1")).toBeUndefined();
  });

  it("a KV read failure fails OPEN — indexes rather than throwing or silently skipping", async () => {
    const { env, aiRun, upsert, kvGet } = makeEnv();
    kvGet.mockRejectedValueOnce(new Error("KV unavailable"));
    await indexSanityContent(makeInput(), env as never);
    expect(aiRun).toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("a KV write failure fails OPEN — the index write itself still succeeds", async () => {
    const { env, upsert, kvPut } = makeEnv();
    kvPut.mockRejectedValueOnce(new Error("KV unavailable"));
    await expect(indexSanityContent(makeInput(), env as never)).resolves.toBeUndefined();
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe("deleteSanityContent — clears the publish hash", () => {
  it("a delete→republish of the SAME documentId re-indexes, even with identical content", async () => {
    const { env, aiRun, upsert, kvStore } = makeEnv();
    const input = makeInput();
    await indexSanityContent(input, env as never);
    expect(kvStore.get("sanity_index_hash:doc-1")).toBeDefined();

    await deleteSanityContent(["doc-1"], env as never);
    expect(kvStore.get("sanity_index_hash:doc-1")).toBeUndefined();

    aiRun.mockClear();
    upsert.mockClear();
    await indexSanityContent(input, env as never); // republish, identical content
    expect(aiRun).toHaveBeenCalled(); // must NOT short-circuit on a stale hash
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("deleting an id with no stored hash is a no-op, not an error", async () => {
    const { env, kvDelete } = makeEnv();
    await expect(deleteSanityContent(["never-indexed"], env as never)).resolves.toBeUndefined();
    expect(kvDelete).toHaveBeenCalledWith("sanity_index_hash:never-indexed");
  });
});

describe("searchContent — reranker call is routed through the AI Gateway", () => {
  it("the rerank ai.run call carries gateway opts tagged content_rerank with caching off (ttl 0)", async () => {
    const { env, aiRun, query } = makeEnv();
    // 3+ results triggers the rerank branch (searchContent only reranks
    // when results.length > 2).
    query.mockResolvedValue({
      matches: [
        { id: "doc-a#0", score: 0.9, metadata: { type: "blog_post", title: "A", slug: "a", tier: "free", isPremium: false } },
        { id: "doc-b#0", score: 0.8, metadata: { type: "blog_post", title: "B", slug: "b", tier: "free", isPremium: false } },
        { id: "doc-c#0", score: 0.7, metadata: { type: "blog_post", title: "C", slug: "c", tier: "free", isPremium: false } },
      ],
    });

    await searchContent("budgeting", "free", env as never, 8);

    // Last aiRun call is the reranker (embedding call happens first).
    const rerankCall = aiRun.mock.calls.find((c) => c[0] === "@cf/baai/bge-reranker-base");
    expect(rerankCall).toBeDefined();
    // aiRun's declared jest.fn signature is 2-arity; the real call site
    // (embeddings.ts's untyped cast) passes a third gateway-opts argument —
    // reach it via an unknown-typed tuple rather than widening the mock's
    // declared signature.
    const opts = (rerankCall as unknown as [string, Record<string, unknown>, unknown])[2];
    expect(opts).toEqual({
      gateway: {
        id: "make-it-compound",
        skipCache: true,
        cacheTtl: 0,
        metadata: { feature: "content_rerank" },
      },
    });
  });
});
