/**
 * Background worker — claims and processes jobs from transactions_sync_queue.
 *
 * Invoked by:
 *   POST /api/jobs/process  (cron-triggered every N minutes)
 *
 * Each call drains up to MAX_JOBS_PER_RUN items. The worker is stateless;
 * concurrent invocations are safe because claim_next_sync_job() uses
 * SELECT FOR UPDATE SKIP LOCKED.
 *
 * The actual Plaid /transactions/sync call lives in `runPlaidSync` below
 * which is a stub today — it returns zero results and a fresh cursor. The
 * sync surface is being built out in a separate workstream; the queue
 * infrastructure must work before the implementation can wire in.
 */

import {
  claimNextJob,
  completeJob,
  failJob,
  rescheduleJob,
  markJobDeadLetter,
} from "@/lib/queue/sync-queue";
import {
  markEventProcessed,
  markEventFailed,
  getWebhookEvent,
} from "@/lib/queue/webhook-events";
import { moveToDeadLetter, MAX_WEBHOOK_ATTEMPTS } from "@/lib/queue/dead-letter";
import { createAdminClient } from "@/lib/supabase/admin";
import type { TransactionsSyncJob } from "@/supabase/types";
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
  }

  return {
    drained,
    succeeded,
    failed,
    deadLettered,
    emptyClaims,
    durationMs: Date.now() - start,
  };
}

type JobOutcome = "completed" | "failed" | "dead_letter";

async function processOneJob(job: TransactionsSyncJob): Promise<JobOutcome> {
  try {
    const result = await runPlaidSync(job);
    await completeJob(job.id, result);

    // Cascade success back to the originating webhook_event if we have one.
    if (job.webhook_event_id) {
      await markEventProcessed(job.webhook_event_id);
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
      return "dead_letter";
    }

    await rescheduleJob(job.id, attemptsSoFar);
    return "failed";
  }
}

// ── Plaid sync (stub) ─────────────────────────────────────────────────────────

/**
 * Execute /transactions/sync for the job's Plaid item.
 *
 * STUB: the production implementation will:
 *   1. Look up plaid_items row by job.plaid_item_id (decrypt access_token)
 *   2. Loop calling plaid.transactionsSync({ access_token, cursor })
 *      using callPlaid() for retry/timeout/circuit-breaker
 *   3. Upsert added/modified rows into transactions, delete removed ids
 *   4. Update plaid_items.cursor and plaid_items.last_synced_at
 *   5. Return cursor before/after and { added, modified, removed } counts
 *
 * Today it does the bookkeeping needed for the queue tests:
 *   • Reads the current cursor from plaid_items (if the row exists)
 *   • Returns empty stats with cursor unchanged
 *
 * Replace this function when wiring in the real sync call.
 */
export async function runPlaidSync(job: TransactionsSyncJob): Promise<{
  cursorBefore: string | null;
  cursorAfter:  string | null;
  stats:        SyncStats;
}> {
  const admin = createAdminClient();

  const { data: item } = await admin
    .from("plaid_items")
    .select("cursor")
    .eq("item_id", job.plaid_item_id)
    .maybeSingle();

  const cursorBefore = item?.cursor ?? null;

  // TODO: real Plaid sync goes here. Until then, mark the item as recently
  // touched so reconciliation doesn't immediately re-enqueue.
  if (item) {
    await admin
      .from("plaid_items")
      .update({ last_synced_at: new Date().toISOString(), last_error: null })
      .eq("item_id", job.plaid_item_id);
  }

  return {
    cursorBefore,
    cursorAfter: cursorBefore,
    stats: { added: 0, modified: 0, removed: 0 },
  };
}
