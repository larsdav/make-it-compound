/**
 * Background worker — claims and processes jobs from transactions_sync_queue.
 *
 * Invoked by:
 *   POST /api/jobs/process  (cron-triggered every N minutes)
 *
 * Each call drains up to MAX_JOBS_PER_RUN items. The worker is stateless;
 * concurrent invocations are safe because claimNextJob() uses a SELECT
 * candidate + conditional UPDATE (D1/SQLite has no SELECT FOR UPDATE SKIP
 * LOCKED). The conditional UPDATE only flips status when it's still
 * 'pending', so two workers can never claim the same row — the loser
 * simply tries again on a different candidate.
 *
 * The actual Plaid traffic + DB writes live in lib/plaid/sync.ts. This
 * file just orchestrates: claim → call sync helper → record outcome.
 */

import { initialSync, incrementalSync } from "@/lib/plaid/sync";
import { logger } from "@/lib/log";

const log = logger.child({ module: "queue.worker" });

import {
  claimNextJob,
  completeJob,
  failJob,
  rescheduleJob,
  markJobDeadLetter,
  skipJob,
} from "@/lib/queue/sync-queue";
import {
  markEventProcessing,
  markEventProcessed,
  markEventFailed,
  getWebhookEvent,
} from "@/lib/queue/webhook-events";
import { moveToDeadLetter, MAX_WEBHOOK_ATTEMPTS } from "@/lib/queue/dead-letter";
import { auditAction } from "@/lib/audit";
import { getEnvAsync, waitUntil } from "@/lib/cf-context";
import type { TransactionsSyncJob } from "@/lib/types/db";
import type { SyncStats } from "@/schemas/domain/queue";

/** Per-job retry ceiling before the job is dead-lettered. */
export const MAX_JOB_ATTEMPTS = 3;

/** Default cap on jobs per worker run — prevents runaway invocations. */
export const DEFAULT_MAX_JOBS_PER_RUN = 10;

export interface WorkerRunResult {
  drained:      number;
  succeeded:    number;
  failed:       number;
  deadLettered: number;
  skipped:      number;
  emptyClaims:  number;
  durationMs:   number;
}

/**
 * Drain the queue up to `maxJobs` items.
 *
 * Returns counters useful for cron telemetry / the /api/health-style view.
 */
export async function processQueue(maxJobs: number = DEFAULT_MAX_JOBS_PER_RUN): Promise<WorkerRunResult> {
  const start = Date.now();
  let drained      = 0;
  let succeeded    = 0;
  let failed       = 0;
  let deadLettered = 0;
  let skipped      = 0;
  let emptyClaims  = 0;

  for (let i = 0; i < maxJobs; i++) {
    const job = await claimNextJob();
    if (!job) {
      emptyClaims++;
      break; // queue empty — stop trying
    }
    drained++;

    const outcome = await processOneJob(job);
    if (outcome === "completed")    succeeded++;
    if (outcome === "failed")       failed++;
    if (outcome === "dead_letter")  deadLettered++;
    if (outcome === "skipped")      skipped++;
  }

  return {
    drained,
    succeeded,
    failed,
    deadLettered,
    skipped,
    emptyClaims,
    durationMs: Date.now() - start,
  };
}

type JobOutcome = "completed" | "failed" | "dead_letter" | "skipped";

async function processOneJob(job: TransactionsSyncJob): Promise<JobOutcome> {
  // Missing plaid_items row → we don't own this Item (orphaned at Plaid,
  // e.g. from an initial-link that failed before the row was persisted).
  // A webhook for an Item we have no token for is NOT a processing failure:
  // retrying can never succeed, and dead-lettering it generates a misleading
  // admin alert. Treat it as a benign, expected skip — audit it and resolve
  // both the job and its webhook event cleanly. Mirrors the consumer worker's
  // graceful `plaid_item_not_found` handling (src/workers/queue-consumer.ts).
  const env = await getEnvAsync();
  const itemExists = await env.DB_CORE
    .prepare("SELECT 1 FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(job.plaid_item_id)
    .first<{ 1: number }>();
  if (!itemExists) {
    log.warn("plaid_item_not_found_skip", { jobId: job.id, plaidItemId: job.plaid_item_id });
    void auditAction({
      userId:       job.user_id,
      action:       "plaid.item_not_found",
      resourceType: "plaid_item",
      success:      true,
      metadata:     { jobId: job.id, plaidItemId: job.plaid_item_id, source: "queue.worker" },
    });
    await skipJob(job.id, "plaid_items row not found — orphaned Item, skipped");
    if (job.webhook_event_id) {
      await markEventProcessed(job.webhook_event_id).catch((err) =>
        log.warn("mark_event_processed_failed", { jobId: job.id, webhookEventId: job.webhook_event_id, err }),
      );
    }
    return "skipped";
  }

  // Flip the originating webhook event to 'processing' so a crash mid-sync
  // leaves a recoverable trace — the reconciliation job can find events
  // stuck in 'processing' and re-enqueue them.
  if (job.webhook_event_id) {
    await markEventProcessing(job.webhook_event_id).catch((err) => log.warn("mark_event_processing_failed", { jobId: job.id, webhookEventId: job.webhook_event_id, err }));
  }

  try {
    const result = await runPlaidSync(job);
    await completeJob(job.id, result);

    // Cascade success back to the originating webhook_event if we have one.
    if (job.webhook_event_id) {
      await markEventProcessed(job.webhook_event_id);
    }

    // Fire-and-forget spending-anomaly check + live UI invalidation. Routed
    // through waitUntil so they survive the worker drain returning — a bare
    // `void promise` is killed by the runtime at response teardown.
    if (job.user_id) {
      const userId = job.user_id;
      waitUntil(
        import("@/lib/anomaly-spending")
          .then((m) => m.detectAndNotifySpendingAnomalies(userId))
          .catch((err) => log.error("anomaly_check_failed", { userId, jobId: job.id, err })),
      );
      waitUntil(
        import("@/lib/realtime")
          .then((m) => m.pushInvalidate(userId, ["transactions", "accounts", "plaid_items"]))
          .catch((err) => log.error("realtime_push_failed", { userId, jobId: job.id, err })),
      );
    }

    return "completed";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const attemptsSoFar = await failJob(job.id, message);

    // Cascade failure back to the webhook event.
    if (job.webhook_event_id) {
      const eventAttempts = await markEventFailed(job.webhook_event_id, message).catch(() => attemptsSoFar);
      // Dead-letter the event if it's exhausted its budget.
      if (eventAttempts >= MAX_WEBHOOK_ATTEMPTS) {
        const event = await getWebhookEvent(job.webhook_event_id);
        if (event) {
          await moveToDeadLetter({
            eventId:     event.id,
            source:      event.source,
            payloadHash: event.payload_hash,
            rawPayload:  event.raw_payload,
            attempts:    eventAttempts,
            lastError:   message,
          });
        }
      }
    }

    if (attemptsSoFar >= MAX_JOB_ATTEMPTS) {
      await markJobDeadLetter(job.id);
      // Surface the dead-letter to the user — they need to know sync is
      // broken so they can reconnect or contact support. Fire-and-forget;
      // a notification failure must not block the worker.
      if (job.user_id) {
        const { notify } = await import("@/lib/notifications");
        void notify({
          userId:    job.user_id,
          type:      "plaid_sync_failed",
          title:     "Transaction sync failed",
          body:      "We hit a wall syncing one of your accounts after several retries. Try reconnecting the account, or contact support if the problem persists.",
          actionUrl: "/app/accounts",
          metadata:  { job_id: job.id, plaid_item_id: job.plaid_item_id, last_error: message },
        });
      }
      return "dead_letter";
    }

    await rescheduleJob(job.id, attemptsSoFar);
    return "failed";
  }
}

// â”€â”€ Plaid sync â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Execute the right sync flavour for the job's Plaid item.
 *
 *   • First time we've ever seen this Item (cursor IS NULL):
 *       use /transactions/get for 90 days of history, then store an empty
 *       cursor so the next call switches to /sync.
 *
 *   • Every subsequent call (cursor is "" or a real value):
 *       /transactions/sync, paginated, with the cursor persisted after
 *       every successful page.
 *
 * The actual Plaid traffic, error classification, and persistence live in
 * lib/plaid/sync.ts. This worker just orchestrates.
 *
 * Plaid is only ever called from this code path or from the manual
 * Refresh-balance button — never from page renders.
 */
export async function runPlaidSync(job: TransactionsSyncJob): Promise<{
  cursorBefore: string | null;
  cursorAfter:  string | null;
  stats:        SyncStats;
}> {
  const env = await getEnvAsync();

  const item = await env.DB_CORE
    .prepare("SELECT cursor FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(job.plaid_item_id)
    .first<{ cursor: string | null }>();
  if (!item) throw new Error(`plaid_items row not found for item_id=${job.plaid_item_id}`);

  const cursorBefore = item.cursor;

  const stats = item.cursor === null
    ? await initialSync(job.plaid_item_id)
    : await incrementalSync(job.plaid_item_id);

  const after = await env.DB_CORE
    .prepare("SELECT cursor FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(job.plaid_item_id)
    .first<{ cursor: string | null }>();

  return {
    cursorBefore,
    cursorAfter: after?.cursor ?? null,
    stats,
  };
}
