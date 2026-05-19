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

const EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";

interface EmbeddingModelResponse {
  data?: number[][];
}

/** Generate a 768-dim embedding for arbitrary text. */
export async function generateEmbedding(text: string, env: CompoundEnv): Promise<number[]> {
  const out = (await env.AI.run(EMBEDDING_MODEL, { text: [text] })) as EmbeddingModelResponse;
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
