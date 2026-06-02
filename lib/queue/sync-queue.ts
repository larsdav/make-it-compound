/**
 * transactions_sync_queue helpers.
 *
 * D1 is still the authoritative store — dedup (`status IN
 * pending|processing`), retry tracking (`attempts`, `last_error`,
 * exponential `rescheduleJob`), cursor lineage (`cursor_before/after`),
 * and admin diagnostics all live on the row. CF Queues do NOT replace
 * the table.
 *
 * What CF Queues DO replace: the every-2-min polling cron. After
 * `enqueueSync` writes the row, it sends a best-effort `{ jobId }`
 * message to `SYNC_TRIGGER_QUEUE`. The consumer drains a batch by
 * invoking the existing /api/jobs/process endpoint (same code path the
 * old cron used). Wake-up latency drops from ~2 min to seconds; D1
 * dedup logic is untouched.
 *
 * If the queue send fails, enqueueSync still returns success — the
 * 30-min reconcile cron picks up any pending rows the queue dropped,
 * so a dead queue degrades to "up to 30 min" latency rather than data
 * loss.
 */

import { getEnvAsync } from "@/lib/cf-context";
import type {
  TransactionsSyncJob,
  SyncJobStatus,
  SyncJobTrigger,
} from "@/lib/types/db";
import type { SyncStats } from "@/schemas/domain/queue";
import { logger } from "@/lib/log";

const log = logger.child({ module: "queue.sync-queue" });

const COLUMNS =
  "id, plaid_item_id, user_id, trigger, webhook_event_id, status, " +
  "scheduled_at, started_at, completed_at, attempts, last_error, " +
  "cursor_before, cursor_after, stats, created_at, updated_at";

interface RawJob {
  id: string;
  plaid_item_id: string;
  user_id: string | null;
  trigger: SyncJobTrigger;
  webhook_event_id: string | null;
  status: SyncJobStatus;
  scheduled_at: string;
  started_at: string | null;
  completed_at: string | null;
  attempts: number;
  last_error: string | null;
  cursor_before: string | null;
  cursor_after: string | null;
  stats: string | null;
  created_at: string;
  updated_at: string;
}

function hydrate(r: RawJob): TransactionsSyncJob {
  let stats: TransactionsSyncJob["stats"] = null;
  if (r.stats) {
    try { stats = JSON.parse(r.stats); } catch { stats = null; }
  }
  return { ...r, stats };
}

export interface EnqueueSyncInput {
  plaidItemId: string;
  userId?: string | null;
  trigger: SyncJobTrigger;
  webhookEventId?: string | null;
  delaySeconds?: number;
}

export async function enqueueSync(input: EnqueueSyncInput): Promise<{
  enqueued: boolean;
  jobId: string | null;
  reason?: string;
}> {
  const env = await getEnvAsync();

  // Coalesce webhook-triggered enqueues if an in-flight job already exists.
  if (input.trigger === "webhook") {
    const existing = await env.DB_CORE
      .prepare(
        `SELECT id FROM transactions_sync_queue
         WHERE plaid_item_id = ? AND status IN ('pending','processing')
         LIMIT 1`,
      )
      .bind(input.plaidItemId)
      .first<{ id: string }>();
    if (existing) {
      return { enqueued: false, jobId: existing.id, reason: "already_queued" };
    }
  }

  const id = crypto.randomUUID();
  const scheduledAt = input.delaySeconds
    ? new Date(Date.now() + input.delaySeconds * 1_000).toISOString()
    : new Date().toISOString();

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO transactions_sync_queue
           (id, plaid_item_id, user_id, trigger, webhook_event_id, scheduled_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.plaidItemId,
        input.userId ?? null,
        input.trigger,
        input.webhookEventId ?? null,
        scheduledAt,
      )
      .run();
  } catch (err) {
    throw new Error(`enqueueSync failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Best-effort wake signal. Never throw — D1 is authoritative; the */30
  // reconcile cron is the backstop. delaySeconds > 0 jobs skip the
  // immediate wake because the consumer would just re-defer them.
  if (env.SYNC_TRIGGER_QUEUE && !input.delaySeconds) {
    try {
      await env.SYNC_TRIGGER_QUEUE.send({ jobId: id, plaidItemId: input.plaidItemId });
    } catch (err) {
      log.warn("wake_signal_send_failed", { err });
    }
  }

  return { enqueued: true, jobId: id };
}

// â”€â”€ Claim â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Atomic claim via SELECT-then-conditional-UPDATE (D1/SQLite has no
 * SELECT FOR UPDATE SKIP LOCKED). The conditional UPDATE only flips
 * status when it's still 'pending', so concurrent workers cannot
 * double-claim — the loser retries with a fresh candidate.
 *
 * `depth` bounds the contention retry. Under heavy concurrency many
 * workers see the same head-of-queue candidate; bounded recursion
 * prevents a pathological stampede from running up D1 reads. The 30-min
 * reconciliation cron picks up anything left in `processing` so a
 * dropped claim is never permanently lost.
 */
const CLAIM_MAX_DEPTH = 5;

export async function claimNextJob(depth = 0): Promise<TransactionsSyncJob | null> {
  if (depth >= CLAIM_MAX_DEPTH) return null;
  const env = await getEnvAsync();
  const now = new Date().toISOString();

  // RANDOM() tiebreaker so concurrent workers don't all race for the exact
  // same head-of-queue row. Ordering primarily by scheduled_at keeps FIFO
  // for distinct schedules; only ties get spread.
  const candidate = await env.DB_CORE
    .prepare(
      `SELECT id FROM transactions_sync_queue
       WHERE status = 'pending' AND scheduled_at <= ?
       ORDER BY scheduled_at ASC, random() LIMIT 1`,
    )
    .bind(now)
    .first<{ id: string }>();
  if (!candidate) return null;

  const claim = await env.DB_CORE
    .prepare(
      `UPDATE transactions_sync_queue
       SET status = 'processing', started_at = ?, attempts = attempts + 1
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(now, candidate.id)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) {
    return claimNextJob(depth + 1);
  }

  const row = await env.DB_CORE
    .prepare(`SELECT ${COLUMNS} FROM transactions_sync_queue WHERE id = ? LIMIT 1`)
    .bind(candidate.id)
    .first<RawJob>();
  return row ? hydrate(row) : null;
}

// â”€â”€ Completion / failure â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function completeJob(
  jobId: string,
  result: { cursorBefore?: string | null; cursorAfter?: string | null; stats: SyncStats },
): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      `UPDATE transactions_sync_queue SET
         status = 'completed',
         completed_at = ?,
         cursor_before = ?,
         cursor_after = ?,
         stats = ?,
         last_error = NULL
       WHERE id = ?`,
    )
    .bind(
      new Date().toISOString(),
      result.cursorBefore ?? null,
      result.cursorAfter ?? null,
      JSON.stringify(result.stats),
      jobId,
    )
    .run();
}

export async function failJob(jobId: string, error: string): Promise<number> {
  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      "UPDATE transactions_sync_queue SET status = 'failed', last_error = ? WHERE id = ?",
    )
    .bind(error, jobId)
    .run();
  const row = await env.DB_CORE
    .prepare("SELECT attempts FROM transactions_sync_queue WHERE id = ? LIMIT 1")
    .bind(jobId)
    .first<{ attempts: number }>();
  return row?.attempts ?? 0;
}

export async function rescheduleJob(jobId: string, attempt: number): Promise<void> {
  const env = await getEnvAsync();
  const delaySeconds = Math.min(30 * Math.pow(4, attempt - 1), 1800);
  const scheduledAt = new Date(Date.now() + delaySeconds * 1_000).toISOString();

  await env.DB_CORE
    .prepare(
      "UPDATE transactions_sync_queue SET status = 'pending', scheduled_at = ? WHERE id = ?",
    )
    .bind(scheduledAt, jobId)
    .run();
}

/**
 * Resolve a job that can never succeed (e.g. the plaid_items row no longer
 * exists — an orphaned Item at Plaid). We mark it `completed` because that
 * is the only terminal, non-retrying status, but stash the reason in
 * `last_error` and write empty stats so admin diagnostics can tell a real
 * sync from a skip. No retry, no dead-letter, no admin alert.
 */
export async function skipJob(jobId: string, reason: string): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      `UPDATE transactions_sync_queue SET
         status = 'completed',
         completed_at = ?,
         stats = '{"skipped":true}',
         last_error = ?
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), reason, jobId)
    .run();
}

export async function markJobDeadLetter(jobId: string): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare("UPDATE transactions_sync_queue SET status = 'dead_letter' WHERE id = ?")
    .bind(jobId)
    .run();
}

// â”€â”€ Status getters â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function getJob(jobId: string): Promise<TransactionsSyncJob | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(`SELECT ${COLUMNS} FROM transactions_sync_queue WHERE id = ? LIMIT 1`)
    .bind(jobId)
    .first<RawJob>();
  return row ? hydrate(row) : null;
}

export async function countJobsByStatus(): Promise<Record<SyncJobStatus, number>> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT status, COUNT(*) AS n FROM transactions_sync_queue GROUP BY status`,
    )
    .all<{ status: SyncJobStatus; n: number }>();
  const counts: Record<SyncJobStatus, number> = {
    pending: 0, processing: 0, completed: 0, failed: 0, dead_letter: 0,
  };
  for (const r of results ?? []) counts[r.status] = r.n;
  return counts;
}
