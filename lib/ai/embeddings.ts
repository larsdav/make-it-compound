/**
 * Workers AI text embeddings + Vectorize upserts.
 *
 * Uses `@cf/baai/bge-base-en-v1.5` which emits 768-dim vectors — matches
 * the `compound-embeddings` index provisioned in wrangler.jsonc.
 *
 * CRITICAL — user isolation: Vectorize has no row-level security. Every
 * query MUST include `filter: { userId: { $eq: <self> } }` so a user
 * cannot read another user's vectors. See lib/ai/transaction-search.ts
 * for the enforced call site.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";

const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

interface EmbeddingModelResponse {
  data?: number[][];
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

// ── Transaction embeddings ───────────────────────────────────────────────────

export interface TransactionEmbeddingInput {
  transactionId: string;
  userId: string;
  merchant: string;
  category: string;
  amount: number;
  date: string;
}

/**
 * Upsert one transaction embedding. The userId is stored in metadata so
 * every query can filter by it for isolation.
 */
export async function upsertTransactionEmbedding(
  input: TransactionEmbeddingInput,
  env: CompoundEnv,
): Promise<void> {
  const text = `${input.merchant} ${input.category} $${Math.abs(input.amount).toFixed(2)} ${input.date}`;
  const values = await generateEmbedding(text, env);
  await env.VECTORIZE.upsert([
    {
      id: input.transactionId,
      values,
      metadata: {
        userId: input.userId,
        category: input.category,
        amount: input.amount,
        date: input.date,
        merchant: input.merchant,
      },
    },
  ]);
}

/** Best-effort batch delete by transaction id. */
export async function deleteTransactionEmbeddings(
  transactionIds: string[],
  env: CompoundEnv,
): Promise<void> {
  if (transactionIds.length === 0) return;
  await env.VECTORIZE.deleteByIds(transactionIds);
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
  await env.VECTORIZE.deleteByIds(documentIds);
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
