/**
 * Durable Vectorize re-index after a budget-method change/restore (Gap 11).
 *
 * A method change re-tags every transaction embedding's method metadata
 * (budgetMethod / bucketOrCategory / methodSpecificId) so semantic search is
 * scoped to the NEW method. The previous inline pass
 * (reindexRecentTransactionEmbeddings) covered only the last 90 days and died
 * with the request on failure; this replaces it with a queue-driven job that
 * walks the user's ENTIRE ledger history in batches, survives worker
 * restarts, and resumes from a cursor on retry.
 *
 * Shape: the change/restore route enqueues ONE message on PLAID_QUEUE
 * (consumed by src/workers/queue-consumer.ts, which holds the AI + VECTORIZE
 * bindings). Each delivery re-indexes one batch (id-ordered cursor, ≤ 50
 * rows — refreshTransactionEmbeddings re-embeds, so batches stay well under
 * the worker budget) and re-enqueues itself with the advanced cursor until a
 * short batch signals completion. A failed batch is redelivered by Queues
 * with the SAME cursor — already-processed rows are upserts, so replays are
 * idempotent.
 *
 * Progress is tracked in KV (`vectorize_reindex_progress:<userId>`, 24h TTL)
 * for support visibility; the key is deleted on completion and the consumer
 * writes a `vectorize_reindex_completed` Analytics Engine metric. The whole
 * job is best-effort by contract: enqueue failures are logged and swallowed —
 * search metadata staleness must never fail a method change.
 *
 * Behavioral contract: specs/ai-features.md + specs/budget-methods.md.
 */

import type { Queue, KVNamespace } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { refreshTransactionEmbeddings } from "@/lib/budget-methods/mapping";

export const REINDEX_BATCH_SIZE = 50;
const PROGRESS_TTL_SECONDS = 86_400;

export type VectorizeReindexReason = "method_change" | "restore";

/** Rides on PLAID_QUEUE next to the webhook/initial_link messages — the
 *  consumer discriminates on `kind`. */
export interface VectorizeReindexMessage {
  kind: "vectorize_reindex_user";
  userId: string;
  reason: VectorizeReindexReason;
  /** Last transaction id of the previous batch (rows are walked in id
   *  order); null on the first batch. */
  cursor: string | null;
  /** Rows re-indexed by prior batches — carried for progress/metrics. */
  processed: number;
  /** Stamped by the enqueue; carried so the KV progress record keeps the
   *  job's true start time across batches. */
  startedAt: string;
}

export interface ReindexProgress {
  reason: VectorizeReindexReason;
  startedAt: string;
  processed: number;
  cursor: string | null;
}

export function reindexProgressKey(userId: string): string {
  return `vectorize_reindex_progress:${userId}`;
}

type ReindexProducerEnv = Pick<CompoundEnv, "PLAID_QUEUE" | "KV_CACHE">;

/** Kick off a full re-index for one user. Fire-and-forget at call sites. */
export async function enqueueVectorizeReindex(
  env: ReindexProducerEnv,
  userId: string,
  reason: VectorizeReindexReason,
): Promise<void> {
  const startedAt = new Date().toISOString();
  const progress: ReindexProgress = { reason, startedAt, processed: 0, cursor: null };
  await env.KV_CACHE.put(reindexProgressKey(userId), JSON.stringify(progress), {
    expirationTtl: PROGRESS_TTL_SECONDS,
  });
  const message: VectorizeReindexMessage = {
    kind: "vectorize_reindex_user",
    userId,
    reason,
    cursor:    null,
    processed: 0,
    startedAt,
  };
  await env.PLAID_QUEUE.send(message);
}

/**
 * Process one batch (queue-consumer side): read the next ≤ 50 transaction ids
 * after the cursor, re-stamp their embeddings, then either re-enqueue the
 * next batch or finish (delete the progress key). Returns the running total
 * so the consumer can emit a completion metric.
 */
export async function processVectorizeReindexBatch(
  env: CompoundEnv,
  msg: VectorizeReindexMessage,
  queue: Queue<unknown>,
  kv: KVNamespace,
): Promise<{ done: boolean; processed: number }> {
  const ledger = ledgerForUser(msg.userId, env);
  const { results } = await (msg.cursor === null
    ? ledger
        .prepare(`SELECT id FROM transactions WHERE user_id = ? ORDER BY id ASC LIMIT ?`)
        .bind(msg.userId, REINDEX_BATCH_SIZE)
    : ledger
        .prepare(`SELECT id FROM transactions WHERE user_id = ? AND id > ? ORDER BY id ASC LIMIT ?`)
        .bind(msg.userId, msg.cursor, REINDEX_BATCH_SIZE)
  ).all<{ id: string }>();

  const ids = (results ?? []).map((r) => r.id);
  if (ids.length > 0) {
    await refreshTransactionEmbeddings(env, msg.userId, ids);
  }
  const processed = msg.processed + ids.length;

  // A short batch means the walk is complete (a user with 0 transactions
  // completes on the first delivery).
  if (ids.length < REINDEX_BATCH_SIZE) {
    await kv.delete(reindexProgressKey(msg.userId));
    return { done: true, processed };
  }

  const cursor = ids[ids.length - 1]!;
  const progress: ReindexProgress = {
    reason:    msg.reason,
    startedAt: msg.startedAt,
    processed,
    cursor,
  };
  await kv.put(reindexProgressKey(msg.userId), JSON.stringify(progress), {
    expirationTtl: PROGRESS_TTL_SECONDS,
  });
  const next: VectorizeReindexMessage = { ...msg, cursor, processed };
  await queue.send(next);
  return { done: false, processed };
}
