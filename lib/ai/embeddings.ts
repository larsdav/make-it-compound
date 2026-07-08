/**
 * Workers AI text embeddings + Vectorize upserts.
 *
 * Uses `@cf/baai/bge-base-en-v1.5` which emits 768-dim vectors — matches
 * the `compound-embeddings` index provisioned in wrangler.jsonc.
 *
 * Two index populations share `compound-embeddings`:
 *   • Sanity content (blog posts, resources, courses) — shared across users,
 *     isolated by tier.
 *   • Transactions — per-user, isolated ONLY by the metadata userId filter
 *     (Vectorize has no row-level security; every transaction query MUST
 *     filter on userId). Metadata carries the budget-method context
 *     (budgetMethod / bucketOrCategory / methodSpecificId) so search can be
 *     scoped to the user's method (Gap 9; specs/ai-features.md).
 */

import type { VectorizeMatches } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import { aiRunGatewayOpts } from "./gateway";
import { filterAiOptedOut } from "./opt-out";
import { aiBudgetExhausted, recordAiCalls } from "./budget";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.embeddings" });

const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

interface EmbeddingModelResponse {
  data?: number[][];
}

/** bge accepts up to 100 texts per call — batch to cut round-trips. */
const EMBED_BATCH = 100;

/**
 * Per-sync ceiling on transactions embedded in one upsert call. Mirrors
 * categorize's DEFAULT_MAX_PER_SYNC (specs/ai-features.md cost guards): a
 * first Plaid link pulls months of history, and without a ceiling one sync
 * fans out into unbounded embedding inference. The tail beyond the cap is
 * left un-embedded — re-covered by the daily backfill / a later mapping
 * refresh; semantic search over it is simply unavailable until then.
 * Override with AI_EMBED_MAX_PER_SYNC.
 */
const DEFAULT_EMBED_MAX_PER_SYNC = 400;

function resolveEmbedMaxPerSync(): number {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.AI_EMBED_MAX_PER_SYNC;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_EMBED_MAX_PER_SYNC;
}

/** Generate a 768-dim embedding for arbitrary text. */
export async function generateEmbedding(text: string, env: CompoundEnv): Promise<number[]> {
  const out = (await env.AI.run(
    EMBEDDING_MODEL,
    { text: [text] },
    aiRunGatewayOpts("embed", 60 * 60 * 24 * 30),
  )) as EmbeddingModelResponse;
  const vec = out.data?.[0];
  if (!vec || vec.length !== 768) {
    throw new Error(`Expected 768-dim embedding, got ${vec?.length ?? "none"}`);
  }
  return vec;
}

/** Batched form — one model call per 100 texts, results in input order. */
export async function generateEmbeddings(texts: string[], env: CompoundEnv): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    const res = (await env.AI.run(
      EMBEDDING_MODEL,
      { text: batch },
      aiRunGatewayOpts("embed", 60 * 60 * 24 * 30),
    )) as EmbeddingModelResponse;
    const vecs = res.data ?? [];
    if (vecs.length !== batch.length || vecs.some((v) => v.length !== 768)) {
      throw new Error(`Expected ${batch.length} 768-dim embeddings, got ${vecs.length}`);
    }
    out.push(...vecs);
  }
  return out;
}

// ── Transaction embeddings (per-user; method-aware metadata) ─────────────────

export interface TransactionEmbeddingInput {
  /** The compound-ledger transactions.id — also the Vectorize vector id. */
  transactionId: string;
  userId: string;
  merchant: string;
  category: string;
  /** Dollars (Plaid sign convention), matching the embedded text. */
  amount: number;
  date: string;
  /** The user's resolved budget method — null when no setup exists. */
  budgetMethod: BudgetMethod | null;
  /** The method bucket/category name the transaction maps to — null when
   *  unmapped (new txn, below-threshold AI confidence). */
  bucketOrCategory: string | null;
  /** FK into the method's mapping table; null when unmapped. */
  methodSpecificId: string | null;
}

/** The embedded text — keep stable: the gateway's 30-day embed cache and the
 *  metadata-refresh path both rely on identical text re-embedding cheaply. */
function transactionEmbeddingText(t: {
  merchant: string; category: string; amount: number; date: string;
}): string {
  return `${t.merchant} ${t.category} $${Math.abs(t.amount).toFixed(2)} ${t.date}`;
}

/**
 * Upsert transaction embeddings in batches. Vectorize metadata rejects null
 * values, so the method fields are OMITTED when null — the search-side
 * fallback query (no budgetMethod filter) is what finds unmapped rows.
 */
export async function upsertTransactionEmbeddings(
  inputs: TransactionEmbeddingInput[],
  env: CompoundEnv,
): Promise<void> {
  if (inputs.length === 0) return;
  // AI opt-out — never embed an opted-out user's transactions. Every caller
  // batches a single user per call; filtering per-row keeps it correct even
  // if a mixed batch ever appears.
  const allowed = await filterAiOptedOut([...new Set(inputs.map((t) => t.userId))], env);
  const allowedSet = new Set(allowed);
  inputs = inputs.filter((t) => allowedSet.has(t.userId));
  if (inputs.length === 0) return;

  // Cost guard 1 — global daily AI-call breaker. Embeddings are a
  // background/shared surface (specs/ai-features.md); when the day's ceiling
  // is hit, skip embedding entirely. Fail-open: every caller is best-effort
  // (`void … .catch`), so a skipped upsert never breaks the Plaid sync — the
  // rows are re-embedded by the daily backfill / a later mapping refresh.
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip_upsert", { skipped: inputs.length });
    return;
  }

  // Cost guard 2 — per-sync volume cap. A first Plaid link pulls months of
  // history; without a ceiling one sync fans out into unbounded embedding
  // calls. Cap the embedded set (input order); the tail is left un-embedded.
  const maxPerSync = resolveEmbedMaxPerSync();
  if (inputs.length > maxPerSync) {
    log.info("embed_per_sync_cap_applied", { total: inputs.length, embedded: maxPerSync });
    inputs = inputs.slice(0, maxPerSync);
  }

  // Record the projected model-call count (one per EMBED_BATCH) against the
  // daily budget before firing, so a burst of concurrent syncs converges on
  // the cap rather than all reading a stale pre-burst counter.
  await recordAiCalls(env, Math.ceil(inputs.length / EMBED_BATCH));

  const values = await generateEmbeddings(inputs.map((t) => transactionEmbeddingText(t)), env);
  await env.VECTORIZE.upsert(
    inputs.map((t, i) => ({
      id: t.transactionId,
      values: values[i]!,
      metadata: {
        userId: t.userId,
        type: "transaction",
        category: t.category,
        amount: t.amount,
        date: t.date,
        merchant: t.merchant,
        ...(t.budgetMethod ? { budgetMethod: t.budgetMethod } : {}),
        ...(t.bucketOrCategory ? { bucketOrCategory: t.bucketOrCategory } : {}),
        ...(t.methodSpecificId ? { methodSpecificId: t.methodSpecificId } : {}),
      },
    })),
  );
}

/** Vectorize enforces a HARD cap of 100 ids per deleteByIds call —
 *  `VECTOR_DELETE_ERROR (code = 40007): too many ids in payload; max id
 *  count is 100` (2026-07-02 prod incident: a Plaid sync passed 114 removed
 *  ids in one call). Every delete path must chunk to this. */
export const VECTORIZE_DELETE_MAX_IDS = 100;

/** deleteByIds in ≤100-id chunks. Sequential on purpose: callers are
 *  best-effort by contract, so a mid-run failure leaves earlier chunks
 *  deleted and the caller's retry re-deletes idempotently. */
export async function deleteVectorsByIdChunked(
  index: CompoundEnv["VECTORIZE"],
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += VECTORIZE_DELETE_MAX_IDS) {
    await index.deleteByIds(ids.slice(i, i + VECTORIZE_DELETE_MAX_IDS));
  }
}

/** Best-effort batch delete by transaction id. */
export async function deleteTransactionEmbeddings(
  transactionIds: string[],
  env: CompoundEnv,
): Promise<void> {
  if (transactionIds.length === 0) return;
  await deleteVectorsByIdChunked(env.VECTORIZE, transactionIds);
}

// ── Transaction search (method-scoped, with unmapped fallback) ───────────────

export interface TransactionSearchHit {
  transactionId: string;
  score: number;
  merchant: string;
  category: string;
  amount: number;
  date: string;
  budgetMethod: BudgetMethod | null;
  bucketOrCategory: string | null;
}

/**
 * Semantic search over transactions for the given user ids (pass the
 * household member ids to search the whole household). At least one id is
 * REQUIRED — the metadata filter is the only thing isolating users in
 * Vectorize.
 *
 * When `method` is set, results are scoped to vectors tagged with that
 * budget method, MERGED with a fallback query over the user's untagged
 * vectors (new/unmapped transactions have no budgetMethod metadata) —
 * method-scoped hits rank first. If the method-scoped query returns nothing,
 * the unfiltered results stand alone so search never comes back empty just
 * because mapping hasn't run yet.
 */
export async function searchTransactions(
  query: string,
  userIds: string | string[],
  env: CompoundEnv,
  opts: { limit?: number; method?: BudgetMethod | null } = {},
): Promise<TransactionSearchHit[]> {
  let ids = Array.isArray(userIds) ? userIds : [userIds];
  if (ids.length === 0 || ids.some((id) => !id)) {
    throw new Error("userIds is required for transaction search");
  }
  if (!query.trim()) return [];
  // AI opt-out — drop opted-out members from the search scope (their rows
  // were never embedded, but the filter also keeps the query from running
  // at all when every id in scope opted out).
  ids = await filterAiOptedOut(ids, env);
  if (ids.length === 0) return [];
  const limit = opts.limit ?? 20;

  // Cost guard — global daily AI-call breaker. Search is a shared AI surface
  // (specs/ai-features.md); when the ceiling is hit, skip the query embedding
  // and return no smart matches — the deterministic fallback the search route
  // already renders as an empty result. Fail-open on unavailable KV.
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip_search");
    return [];
  }
  await recordAiCalls(env, 1);

  const vec = await generateEmbedding(query, env);

  // Single-id callers keep the cheaper $eq filter; household callers use
  // $in. Both forms enforce isolation at the index level.
  const userFilter = ids.length === 1
    ? { userId: { $eq: ids[0]! } }
    : { userId: { $in: ids } };

  const queries: Promise<VectorizeMatches>[] = [];
  if (opts.method) {
    // Primary: method-scoped. Secondary: everything for the user — catches
    // unmapped vectors (no budgetMethod field) and pre-method history.
    queries.push(
      env.VECTORIZE.query(vec, {
        topK: limit,
        filter: { ...userFilter, budgetMethod: { $eq: opts.method } },
        returnMetadata: "all",
      }),
      env.VECTORIZE.query(vec, { topK: limit, filter: userFilter, returnMetadata: "all" }),
    );
  } else {
    queries.push(
      env.VECTORIZE.query(vec, { topK: limit, filter: userFilter, returnMetadata: "all" }),
    );
  }
  const results = await Promise.all(queries);

  const seen = new Set<string>();
  const hits: TransactionSearchHit[] = [];
  for (const res of results) {
    for (const m of res.matches ?? []) {
      // The index also holds Sanity content; the userId filter excludes it,
      // but keep a type guard for safety. Legacy transaction vectors
      // (pre-Gap-9) carry no `type` field — accept those too.
      const t = m.metadata?.type;
      if (t !== undefined && t !== "transaction") continue;
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      hits.push({
        transactionId: m.id,
        score: m.score,
        merchant: (m.metadata?.merchant as string) ?? "",
        category: (m.metadata?.category as string) ?? "",
        amount: (m.metadata?.amount as number) ?? 0,
        date: (m.metadata?.date as string) ?? "",
        budgetMethod: (m.metadata?.budgetMethod as BudgetMethod | undefined) ?? null,
        bucketOrCategory: (m.metadata?.bucketOrCategory as string | undefined) ?? null,
      });
      if (hits.length >= limit) break;
    }
    if (hits.length >= limit) break;
  }
  return hits;
}

// ── Content embeddings (Sanity blog / resources) ─────────────────────────────

export type ContentType = "blog_post" | "resource" | "course";
export type ContentTier = "free" | "subscriber" | "coach" | "admin";

export interface ContentEmbeddingInput {
  documentId: string;
  type: ContentType;
  title: string;
  body: string;
  tags: string[];
  slug: string;
  isPremium: boolean;
  tier: ContentTier;
}

export async function indexSanityContent(
  input: ContentEmbeddingInput,
  env: CompoundEnv,
): Promise<void> {
  const text =
    `${input.title}\n\n${input.tags.join(" ")}\n\n${input.body.slice(0, 2000)}`;
  const values = await generateEmbedding(text, env);
  await env.VECTORIZE.upsert([
    {
      id: input.documentId,
      values,
      metadata: {
        type: input.type,
        title: input.title,
        slug: input.slug,
        tags: input.tags,
        isPremium: input.isPremium,
        tier: input.tier,
        indexedAt: new Date().toISOString(),
      },
    },
  ]);
}

export async function deleteSanityContent(
  documentIds: string[],
  env: CompoundEnv,
): Promise<void> {
  if (documentIds.length === 0) return;
  await deleteVectorsByIdChunked(env.VECTORIZE, documentIds);
}

// ── Content search (Sanity index → tier-gated results) ───────────────────────

export interface ContentSearchResult {
  documentId: string;
  title: string;
  slug: string;
  type: ContentType;
  score: number;
  isPremium: boolean;
  tier: ContentTier;
  locked: boolean;
}

const TIER_ORDER: Record<ContentTier, number> = {
  free: 0,
  subscriber: 1,
  coach: 2,
  admin: 3,
};

/**
 * Semantic search over indexed Sanity content. Returns results with a
 * `locked` flag derived from the requesting user's tier vs the content's
 * tier — premium content above the caller's tier is surfaced as locked so
 * the UI can render an upgrade prompt instead of the body.
 *
 * No user filter — content is shared across users; isolation is by tier.
 */
export async function searchContent(
  query: string,
  userTier: ContentTier,
  env: CompoundEnv,
  limit = 20,
): Promise<ContentSearchResult[]> {
  if (!query.trim()) return [];
  const values = await generateEmbedding(query, env);

  const res = await env.VECTORIZE.query(values, {
    topK: Math.min(limit, 30),
    filter: { type: { $in: ["blog_post", "resource", "course"] } },
    returnMetadata: "all",
  });

  const userRank = TIER_ORDER[userTier] ?? 0;

  return (res.matches ?? [])
    .filter((m) => m.score > 0.6)
    .map((m) => {
      const contentTier = ((m.metadata?.tier as ContentTier) ?? "free");
      const isPremium = Boolean(m.metadata?.isPremium);
      const locked = isPremium && userRank < (TIER_ORDER[contentTier] ?? 0);
      return {
        documentId: m.id,
        title: (m.metadata?.title as string) ?? "",
        slug: (m.metadata?.slug as string) ?? "",
        type: (m.metadata?.type as ContentType) ?? "blog_post",
        score: m.score,
        isPremium,
        tier: contentTier,
        locked,
      };
    });
}
