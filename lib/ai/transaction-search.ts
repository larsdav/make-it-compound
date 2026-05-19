/**
 * Semantic transaction search via Vectorize.
 *
 * The user types a natural-language query ("food I bought last month",
 * "amazon stuff") and we match on meaning, not keyword. Avoids the
 * `WHERE merchant LIKE '%food%'` problem where Plaid's raw merchant names
 * (WHOLEFDS, PANDA EXPRESS #4421) don't contain the search word.
 *
 * Returns transaction IDs + scores. The caller hydrates full rows from
 * compound-ledger and re-applies the Vectorize ranking.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { generateEmbedding } from "@/lib/ai/embeddings";

export interface TransactionSearchResult {
  transactionId: string;
  score: number;
  category: string;
  amount: number;
  date: string;
  merchant: string;
}

/**
 * Search this user's transactions. `userId` is REQUIRED — the metadata
 * filter is the only thing isolating users from each other in Vectorize.
 */
export async function searchTransactions(
  query: string,
  userId: string,
  env: CompoundEnv,
  limit = 20,
): Promise<TransactionSearchResult[]> {
  if (!userId) throw new Error("userId is required for transaction search");
  if (!query.trim()) return [];

  const vec = await generateEmbedding(query, env);

  const results = await env.VECTORIZE.query(vec, {
    topK: limit,
    filter: { userId: { $eq: userId } }, // MANDATORY user isolation
    returnMetadata: "all",
  });

  return (results.matches ?? []).map((m) => ({
    transactionId: m.id,
    score: m.score,
    category: (m.metadata?.category as string) ?? "Other",
    amount: (m.metadata?.amount as number) ?? 0,
    date: (m.metadata?.date as string) ?? "",
    merchant: (m.metadata?.merchant as string) ?? "",
  }));
}
