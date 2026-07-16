/**
 * Workers AI text embeddings + Vectorize upserts.
 *
 * Uses `@cf/baai/bge-base-en-v1.5` which emits 768-dim vectors — matches
 * both indexes provisioned in wrangler.jsonc.
 *
 * TWO SEPARATE INDEXES (split 2026-07-14; they shared compound-embeddings
 * before that):
 *   • `VECTORIZE` (compound-embeddings) — transactions ONLY. Per-user,
 *     isolated ONLY by the metadata userId filter (Vectorize has no
 *     row-level security; every transaction query MUST filter on userId).
 *     Metadata carries the budget-method context (budgetMethod /
 *     bucketOrCategory / methodSpecificId) so search can be scoped to the
 *     user's method (Gap 9; specs/ai-features.md).
 *   • `VECTORIZE_CONTENT` (compound-content) — Sanity content (blog posts,
 *     resources, courses). Shared across users, tier-gated at read time.
 *     Split out so the PUBLIC unauthenticated /api/search path queries an
 *     index that physically holds no user data — a dropped filter can no
 *     longer expose transaction embeddings. Never write user data here.
 */

import { createHash } from "node:crypto";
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
  /** Raw bank descriptor (transactions.name) — often carries tokens the
   *  cleaned merchant loses (city, product line). Optional: absent on older
   *  callers; the text builder skips it when it duplicates `merchant`. */
  name?: string;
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

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The embedded text — keep stable: the gateway's 30-day embed cache and the
 *  metadata-refresh path both rely on identical text re-embedding cheaply.
 *  (v2 2026-07-14: added raw descriptor, method bucket, and human month-year
 *  — richer semantics for common-language queries; full index re-embedded via
 *  POST /api/jobs/vectorize-backfill the same day.) */
function transactionEmbeddingText(t: {
  merchant: string; name?: string; category: string; amount: number; date: string;
  bucketOrCategory?: string | null;
}): string {
  const parts = [t.merchant];
  if (t.name && t.name.toLowerCase() !== t.merchant.toLowerCase()) parts.push(t.name);
  parts.push(t.category);
  if (t.bucketOrCategory && t.bucketOrCategory !== t.category) parts.push(t.bucketOrCategory);
  parts.push(`$${Math.abs(t.amount).toFixed(2)}`, t.date);
  const m = parseInt(t.date.slice(5, 7), 10);
  if (m >= 1 && m <= 12) parts.push(`${MONTH_NAMES[m - 1]} ${t.date.slice(0, 4)}`);
  return parts.join(" ");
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

/** Chunking targets (chars). ~1,100 chars ≈ 200–280 tokens — comfortably
 *  inside bge's 512-token window even with the title prefix, so no part of a
 *  post is invisible to the model. (Pre-chunking, `body.slice(0, 2000)` made
 *  ~85% of a long post unsearchable — the 2026-07-14 chunking fix.) */
const CHUNK_TARGET = 1100;
/** Max carried-over tail sentence length between chunks (context continuity). */
const CHUNK_OVERLAP = 180;
/** Hard cap on chunks per document (40 × ~1.1k chars ≈ a 9k-word post). */
const CHUNK_MAX = 40;
/** Blind stale-tail delete width on re-index — deleteByIds on absent ids is
 *  a no-op, so over-deleting costs nothing; a post would need to shrink by
 *  >30 chunks in one edit to leak a stale vector. */
const CHUNK_DELETE_TAIL = 30;

/** Sentence-boundary chunker. Exported for tests. */
export function chunkContentText(text: string, target = CHUNK_TARGET): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= target) return [clean];
  // Hard-split pathological sentences longer than the target so the
  // accumulator always terminates.
  const sentences = clean.split(/(?<=[.!?])\s+/).flatMap((s) => {
    if (s.length <= target) return [s];
    const parts: string[] = [];
    for (let i = 0; i < s.length; i += target) parts.push(s.slice(i, i + target));
    return parts;
  });
  const chunks: string[] = [];
  let cur = "";
  let prevTail = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > target) {
      chunks.push(cur);
      cur = prevTail && prevTail.length <= CHUNK_OVERLAP ? `${prevTail} ${s}` : s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
    prevTail = s;
  }
  if (cur) chunks.push(cur);
  return chunks.slice(0, CHUNK_MAX);
}

/** KV key for the publish-hash skip (2026-07-16) — see indexSanityContent. */
function sanityIndexHashKey(documentId: string): string {
  return `sanity_index_hash:${documentId}`;
}

/**
 * Stable hash over EVERYTHING that lands in the index for this document: the
 * raw chunk texts (covers both the embedded text and the derived `snippet`
 * metadata, which is just a slice of a chunk) plus every other upserted
 * metadata field (type/title/slug/tags/isPremium/tier). `chunk` (position)
 * and `indexedAt` (a timestamp) are intentionally excluded — they're
 * derived/incidental, not indexed *content*. A fixed key order in the
 * literal keeps JSON.stringify deterministic across calls.
 */
function computeContentIndexHash(input: ContentEmbeddingInput, chunks: string[]): string {
  const payload = JSON.stringify({
    type: input.type,
    title: input.title,
    slug: input.slug,
    tags: input.tags,
    isPremium: input.isPremium,
    tier: input.tier,
    chunks,
  });
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Chunked upsert (2026-07-14): one vector PER CHUNK, ids `${docId}#${i}`,
 * each embedded with the title+tags prefix so every chunk stays anchored to
 * its topic. Metadata carries a 300-char `snippet` of the chunk so search
 * results can show the passage that matched. Re-indexing a shorter revision
 * blind-deletes the stale tail (and the legacy un-chunked bare-docId vector).
 *
 * Publish-hash skip (2026-07-16): Sanity fires this webhook on every
 * create/update, including metadata-only edits and no-op republishes — those
 * carry no CONTENT change, so re-embedding every chunk is pure waste. Before
 * touching the model, compare `computeContentIndexHash` against the last
 * stored hash (KV `sanity_index_hash:<documentId>`); an exact match means
 * Vectorize already holds an up-to-date vector for every indexed field, so
 * skip embedding AND the Vectorize write entirely. Vectorize itself can't do
 * metadata-only updates, so any REAL change to an indexed field still
 * produces a different hash and correctly re-embeds. Fail-open: a KV read
 * error is treated as "no stored hash" (re-indexes, never blocks).
 */
export async function indexSanityContent(
  input: ContentEmbeddingInput,
  env: CompoundEnv,
): Promise<void> {
  const chunks = chunkContentText(input.body);
  if (chunks.length === 0) chunks.push(""); // title-only doc still gets one vector

  const hashKey = sanityIndexHashKey(input.documentId);
  const nextHash = computeContentIndexHash(input, chunks);
  const prevHash = await env.KV_CACHE.get(hashKey).catch(() => null);
  if (prevHash && prevHash === nextHash) {
    log.info("content_index_skipped_unchanged", { documentId: input.documentId });
    return;
  }

  const texts = chunks.map((c) =>
    `${input.title}\n\n${input.tags.join(" ")}\n\n${c}`.trim(),
  );
  // Global breaker / AI_ENABLED kill switch — this was the one embedding
  // writer without the check. Skipping is safe: the Sanity webhook re-indexes
  // on the next publish, and the content backfill re-covers the gap.
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip_content_index", { documentId: input.documentId });
    return;
  }
  await recordAiCalls(env, Math.ceil(texts.length / EMBED_BATCH));
  const values = await generateEmbeddings(texts, env);
  const index = requireContentIndex(env);
  await index.upsert(
    texts.map((_, i) => ({
      id: `${input.documentId}#${i}`,
      values: values[i]!,
      metadata: {
        type: input.type,
        title: input.title,
        slug: input.slug,
        tags: input.tags,
        isPremium: input.isPremium,
        tier: input.tier,
        chunk: i,
        snippet: (chunks[i] || input.title).slice(0, 300),
        indexedAt: new Date().toISOString(),
      },
    })),
  );
  // Stale cleanup: the legacy un-chunked vector (bare docId) + tail chunks
  // from a longer previous revision. No stored chunk-count state needed.
  await deleteVectorsByIdChunked(index, [
    input.documentId,
    ...Array.from({ length: CHUNK_DELETE_TAIL }, (_, k) => `${input.documentId}#${texts.length + k}`),
  ]);

  // Store the new hash AFTER a successful upsert — a failed indexing run
  // must never mark stale content as fresh. No expiration: the hash is only
  // ever superseded by a new publish or cleared by deleteSanityContent.
  await env.KV_CACHE.put(hashKey, nextHash).catch(() => undefined);
}

export async function deleteSanityContent(
  documentIds: string[],
  env: CompoundEnv,
): Promise<void> {
  if (documentIds.length === 0) return;
  // Expand to every possible chunk id (plus the legacy bare id) — absent ids
  // are a free no-op for deleteByIds.
  const ids = documentIds.flatMap((d) => [
    d,
    ...Array.from({ length: CHUNK_MAX + CHUNK_DELETE_TAIL }, (_, i) => `${d}#${i}`),
  ]);
  await deleteVectorsByIdChunked(requireContentIndex(env), ids);
  // Clear the publish-hash too — a delete→republish of the same documentId
  // must re-index unconditionally, never short-circuit on a stale hash from
  // before the delete.
  await Promise.all(
    documentIds.map((d) => env.KV_CACHE.delete(sanityIndexHashKey(d)).catch(() => undefined)),
  );
}

/** The public-content index (compound-content). Throws when unbound rather
 *  than silently falling back to the transaction index — mirrors the
 *  requirePrivateR2 pattern. Main worker only; the consumer never binds it. */
function requireContentIndex(env: CompoundEnv): VectorizeIndex {
  if (!env.VECTORIZE_CONTENT) {
    throw new Error("VECTORIZE_CONTENT binding is not configured — content indexing/search requires the compound-content index (wrangler.jsonc, main worker)");
  }
  return env.VECTORIZE_CONTENT;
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
  /** The best-matching chunk's text (≤300 chars) — shows WHY it matched.
   *  Absent on legacy un-chunked vectors until the re-index completes. */
  snippet?: string;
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

  // Cost guard — global daily AI-call breaker, mirroring searchTransactions.
  // This is the only UNAUTHENTICATED ai.run path in the app (/api/search is
  // public), so the breaker matters here most: past the daily ceiling, skip
  // the query embedding and return no results — BlogSearch already renders
  // that as a graceful empty state. Fail-open on unavailable KV/D1.
  if (await aiBudgetExhausted(env)) {
    log.warn("budget_exhausted_skip_content_search");
    return [];
  }
  await recordAiCalls(env, 1);

  const values = await generateEmbedding(query, env);

  // The type filter is defense-in-depth on the dedicated content index
  // (nothing else lives there) and future-proofs per-type scoping. Its
  // metadata index exists on compound-content (created 2026-07-14, BEFORE
  // any vectors — the metadata-index-first rule in specs/ai-features.md).
  // topK 20 = the Vectorize ceiling with returnMetadata "all". Chunked
  // vectors (2026-07-14) mean 20 chunk hits collapse to fewer documents —
  // dedup below keeps each document's best-scoring chunk.
  const res = await requireContentIndex(env).query(values, {
    topK: 20,
    filter: { type: { $in: ["blog_post", "resource", "course"] } },
    returnMetadata: "all",
  });

  const userRank = TIER_ORDER[userTier] ?? 0;

  // Relevance cutoff calibrated against the LIVE compound-content index
  // (2026-07-14, 18 posts). Scores are INDEX-SIZE-SENSITIVE: on the old
  // shared compound-embeddings index (transactions dominating) the junk
  // ceiling was ~0.41 and keyword matches ~0.47; on the small dedicated
  // index everything compresses upward — correct keyword matches ~0.58
  // ("envelope" → the methods post), fully irrelevant queries top out
  // ~0.50, full sentences 0.70+. 0.52 splits that. The original 0.6 cutoff
  // returned zero results for exact-topic single-word searches.
  // Re-calibrate empirically if the model changes OR the corpus grows
  // materially; don't add the bge query-instruction prefix (tested: it
  // lowers scores here).
  // Dedup chunk hits to documents, keeping each doc's best-scoring chunk
  // (ids are `${docId}#${chunk}`; legacy bare ids pass through unchanged).
  const byDoc = new Map<string, ContentSearchResult>();
  for (const m of res.matches ?? []) {
    if (m.score <= 0.52) continue;
    const docId = m.id.split("#")[0]!;
    const prev = byDoc.get(docId);
    if (prev && prev.score >= m.score) continue;
    const contentTier = ((m.metadata?.tier as ContentTier) ?? "free");
    const isPremium = Boolean(m.metadata?.isPremium);
    byDoc.set(docId, {
      documentId: docId,
      title: (m.metadata?.title as string) ?? "",
      slug: (m.metadata?.slug as string) ?? "",
      type: (m.metadata?.type as ContentType) ?? "blog_post",
      score: m.score,
      isPremium,
      tier: contentTier,
      locked: isPremium && userRank < (TIER_ORDER[contentTier] ?? 0),
      ...(typeof m.metadata?.snippet === "string" ? { snippet: m.metadata.snippet } : {}),
    });
  }
  const results = [...byDoc.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  // Best-effort rerank (order-only) — a cross-encoder pass over the doc-best
  // snippets beats raw cosine order, especially for question-form queries.
  // Fail-open: any model/budget issue keeps the cosine order.
  if (results.length > 2) {
    try {
      if (!(await aiBudgetExhausted(env))) {
        await recordAiCalls(env, 1);
        // Untyped call: this workers-types version omits the reranker input's
        // `query` property (doc comment present, property missing) — the
        // runtime API requires it. Cast keeps the gateway-opts third argument
        // (every other call site's shape) so this call gets AI Gateway
        // analytics tagging too, not just a raw env.AI.run.
        const aiRun = env.AI.run.bind(env.AI) as (
          m: string,
          i: Record<string, unknown>,
          opts?: ReturnType<typeof aiRunGatewayOpts>,
        ) => Promise<unknown>;
        const rr = (await aiRun(
          "@cf/baai/bge-reranker-base",
          {
            query,
            contexts: results.map((r) => ({ text: `${r.title}. ${r.snippet ?? ""}` })),
          },
          // ttl 0 — result varies per query, caching pointless; the point is
          // analytics tagging/visibility in the gateway dashboard.
          aiRunGatewayOpts("content_rerank", 0),
        )) as { response?: Array<{ id: number; score: number }> };
        if (Array.isArray(rr?.response) && rr.response.length > 0) {
          const order = [...rr.response].sort((a, b) => b.score - a.score);
          const seen = new Set<number>();
          const reranked: ContentSearchResult[] = [];
          for (const r of order) {
            const item = results[r.id];
            if (item && !seen.has(r.id)) { seen.add(r.id); reranked.push(item); }
          }
          for (let i = 0; i < results.length; i++) if (!seen.has(i)) reranked.push(results[i]!);
          return reranked;
        }
      }
    } catch (err) {
      log.warn("content_rerank_failed", { err: String(err) });
    }
  }
  return results;
}
