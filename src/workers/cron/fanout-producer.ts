/**
 * Shared producer-side helpers for the per-user fanout queue.
 *
 * The per-user crons (weekly-score, nudge, monthly-report) used to process at
 * most BATCH=200 users inline per run, cursor-paginated across runs. Because
 * those crons only fire once per week/month, the effective coverage was
 * `200 users / week` — at >200 eligible users a given user was scored/emailed
 * once every `ceil(N/200)` weeks instead of every week. See
 * docs/ledger-sharding-runbook.md and the perf audit for the full write-up.
 *
 * The fix: the cron is now a *producer*. It scans the WHOLE eligible set with
 * keyset pagination and enqueues one `compound-fanout-queue` message per user.
 * The consumer (handleFanoutBatch) processes them in parallel batches with CF
 * Queues handling retry / backoff / DLQ. Coverage is now "every eligible user,
 * every run" with no inline CPU cliff.
 *
 * Both helpers here are intentionally tiny and binding-agnostic so every
 * producer shares the same chunking + pagination contract.
 */

import type { Queue } from "@cloudflare/workers-types";
import type { FanoutQueueMessage } from "@/schemas/domain/fanout-queue";

/**
 * Queue.sendBatch is capped at 100 messages per call. Chunk larger lists into
 * 100-message batches. (Previously a private helper in daily.ts — hoisted here
 * so every producer uses one implementation.)
 */
export async function sendFanoutBatch(
  queue:    Queue<unknown>,
  messages: FanoutQueueMessage[],
): Promise<void> {
  const CHUNK = 100;
  for (let i = 0; i < messages.length; i += CHUNK) {
    const slice = messages.slice(i, i + CHUNK);
    await queue.sendBatch(slice.map((body) => ({ body })));
  }
}

/**
 * Keyset-paginate an eligible-user query and enqueue one fanout message per
 * row, covering the ENTIRE eligible set in a single cron invocation.
 *
 * `nextPage(cursor, limit)` must run the producer's own SELECT with
 * `... AND <idCol> > ? ORDER BY <idCol> LIMIT ?` and return the page's ids in
 * ascending id order. The loop advances the cursor to the last id of each page
 * and stops when a page is short (fewer than `pageSize` rows).
 *
 * Returns the total number of messages enqueued. Producer work is cheap (id
 * reads + queue sends) so a full scan fits comfortably in the cron CPU budget
 * even at hundreds of thousands of users; the expensive per-user work happens
 * later in the consumer, one message at a time.
 */
export async function scanAndEnqueue(
  queue:       Queue<unknown>,
  nextPage:    (cursor: string, limit: number) => Promise<string[]>,
  makeMessage: (userId: string) => FanoutQueueMessage,
  pageSize     = 1_000,
): Promise<number> {
  let cursor = "";
  let total  = 0;
  // Hard safety bound: at pageSize=1000 this caps a single run at 5M users,
  // far past the shard-needed threshold. Prevents an unbounded loop if a
  // buggy nextPage ever returns a non-advancing cursor.
  for (let guard = 0; guard < 5_000; guard++) {
    const ids = await nextPage(cursor, pageSize);
    if (ids.length === 0) break;
    await sendFanoutBatch(queue, ids.map(makeMessage));
    total += ids.length;
    if (ids.length < pageSize) break;
    cursor = ids[ids.length - 1]!;
  }
  return total;
}
