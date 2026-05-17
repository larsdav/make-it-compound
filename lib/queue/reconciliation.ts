/**
 * Reconciliation job — periodically inspects state for problems the
 * webhook-driven path could miss, and re-triggers work where needed.
 *
 * Scenarios handled:
 *   1. Plaid items with last_synced_at older than STALE_THRESHOLD_MIN that
 *      have no in-flight queue job → enqueue a fresh sync.
 *   2. Jobs stuck in 'processing' for longer than STUCK_THRESHOLD_MIN
 *      (worker crashed mid-flight, etc.) → mark failed so the retry loop
 *      can pick them up.
 *   3. Webhook_events stuck in 'received' / 'processing' for too long with
 *      no associated queue job → re-enqueue.
 *
 * Run via POST /api/jobs/reconcile (typically every 15–30 minutes).
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { enqueueSync, failJob } from "@/lib/queue/sync-queue";

/** Item is considered stale this many minutes after its last successful sync. */
export const STALE_SYNC_THRESHOLD_MIN = 360; // 6 hours
/** Job stuck in 'processing' this long is presumed dead. */
export const STUCK_JOB_THRESHOLD_MIN  = 15;
/** Webhook event stuck in non-terminal state this long is re-enqueued. */
export const STUCK_EVENT_THRESHOLD_MIN = 30;

export interface ReconciliationResult {
  staleItemsEnqueued:     number;
  stuckJobsReset:         number;
  stuckEventsReenqueued:  number;
  durationMs:             number;
}

export async function runReconciliation(): Promise<ReconciliationResult> {
  const start = Date.now();

  const [staleItemsEnqueued, stuckJobsReset, stuckEventsReenqueued] = await Promise.all([
    reconcileStaleItems(),
    resetStuckJobs(),
    reenqueueStuckEvents(),
  ]);

  return {
    staleItemsEnqueued,
    stuckJobsReset,
    stuckEventsReenqueued,
    durationMs: Date.now() - start,
  };
}

// ── Stale items ──────────────────────────────────────────────────────────────

/**
 * Find active Plaid items with no recent sync and no queued job, then
 * enqueue a reconciliation-triggered sync for each.
 */
async function reconcileStaleItems(): Promise<number> {
  const admin = createAdminClient();
  const staleBefore = new Date(Date.now() - STALE_SYNC_THRESHOLD_MIN * 60_000).toISOString();

  // Items whose last_synced_at is stale (or null) and whose status is active.
  const { data: items, error } = await admin
    .from("plaid_items")
    .select("item_id, user_id, last_synced_at")
    .eq("status", "active")
    .or(`last_synced_at.is.null,last_synced_at.lt.${staleBefore}`)
    .limit(100);

  if (error) {
    console.error("[reconciliation] stale items query failed:", error.message);
    return 0;
  }

  if (!items || items.length === 0) return 0;

  // For each stale item, attempt to enqueue. enqueueSync() coalesces if a
  // pending/processing job already exists for the item, so this is safe.
  let enqueued = 0;
  for (const item of items) {
    const result = await enqueueSync({
      plaidItemId: item.item_id,
      userId:      item.user_id,
      trigger:     "reconciliation",
    }).catch(() => ({ enqueued: false }));
    if (result.enqueued) enqueued++;
  }

  return enqueued;
}

// ── Stuck jobs ───────────────────────────────────────────────────────────────

/**
 * Reset jobs that have been 'processing' too long. The worker route's
 * lifetime is bounded by the Cloudflare CPU budget; if a job didn't reach
 * a terminal state, the worker crashed or the function timed out.
 *
 * We mark such jobs as 'failed' so the standard back-off retry loop in
 * the worker can claim them again. attempts is preserved so the
 * dead-letter threshold still applies.
 */
async function resetStuckJobs(): Promise<number> {
  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - STUCK_JOB_THRESHOLD_MIN * 60_000).toISOString();

  const { data: stuck, error } = await admin
    .from("transactions_sync_queue")
    .select("id")
    .eq("status", "processing")
    .lt("started_at", cutoff)
    .limit(100);

  if (error) {
    console.error("[reconciliation] stuck jobs query failed:", error.message);
    return 0;
  }
  if (!stuck || stuck.length === 0) return 0;

  let reset = 0;
  for (const job of stuck) {
    await failJob(job.id, "stuck_in_processing_reset_by_reconciliation").catch(() => 0);
    reset++;
  }
  return reset;
}

// ── Stuck webhook events ─────────────────────────────────────────────────────

/**
 * Webhook events that arrived but never made it onto the queue (e.g. the
 * webhook handler crashed after recording but before enqueueing). Find them
 * and re-enqueue.
 */
async function reenqueueStuckEvents(): Promise<number> {
  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - STUCK_EVENT_THRESHOLD_MIN * 60_000).toISOString();

  // Events received before the cutoff that are still in 'received' OR
  // 'processing' with no completed job.
  const { data: stuck, error } = await admin
    .from("webhook_events")
    .select("id, item_id")
    .in("status", ["received", "processing"])
    .lt("received_at", cutoff)
    .not("item_id", "is", null)
    .limit(100);

  if (error) {
    console.error("[reconciliation] stuck events query failed:", error.message);
    return 0;
  }
  if (!stuck || stuck.length === 0) return 0;

  let reenqueued = 0;
  for (const event of stuck) {
    if (!event.item_id) continue;
    const result = await enqueueSync({
      plaidItemId:    event.item_id,
      trigger:        "reconciliation",
      webhookEventId: event.id,
    }).catch(() => ({ enqueued: false }));
    if (result.enqueued) reenqueued++;
  }

  return reenqueued;
}
