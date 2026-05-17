/**
 * transactions_sync_queue helpers.
 *
 * The queue stores work items for Plaid /transactions/sync calls. The worker
 * route claims jobs via the SECURITY DEFINER function `claim_next_sync_job`
 * (atomic UPDATE … FOR UPDATE SKIP LOCKED).
 *
 * Lifecycle: pending → processing → (completed | failed → dead_letter)
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type {
  TransactionsSyncJob,
  SyncJobStatus,
  SyncJobTrigger,
} from "@/supabase/types";
import type { SyncStats } from "@/schemas/domain/queue";

export interface EnqueueSyncInput {
  plaidItemId:    string;
  userId?:        string | null;
  trigger:        SyncJobTrigger;
  webhookEventId?: string | null;
  /** Optional delay before the job becomes eligible. */
  delaySeconds?:  number;
}

/**
 * Enqueue a new sync job. If a pending or processing job already exists
 * for the same plaid_item_id from a 'webhook' trigger, we skip the insert
 * to coalesce bursts of webhooks for the same item (Plaid sends one
 * SYNC_UPDATES_AVAILABLE per batch — a single in-flight job catches them).
 */
export async function enqueueSync(input: EnqueueSyncInput): Promise<{
  enqueued:    boolean;
  jobId:       string | null;
  reason?:     string;
}> {
  const admin = createAdminClient();

  // Coalesce only for webhook triggers — manual/initial/reconciliation
  // always create a fresh row so admins / users get a definite handle.
  if (input.trigger === "webhook") {
    const { data: existing } = await admin
      .from("transactions_sync_queue")
      .select("id")
      .eq("plaid_item_id", input.plaidItemId)
      .in("status", ["pending", "processing"])
      .limit(1)
      .maybeSingle();

    if (existing) {
      return { enqueued: false, jobId: existing.id, reason: "already_queued" };
    }
  }

  const scheduledAt = input.delaySeconds
    ? new Date(Date.now() + input.delaySeconds * 1_000).toISOString()
    : new Date().toISOString();

  const { data, error } = await admin
    .from("transactions_sync_queue")
    .insert({
      plaid_item_id:     input.plaidItemId,
      user_id:           input.userId        ?? null,
      trigger:           input.trigger,
      webhook_event_id:  input.webhookEventId ?? null,
      scheduled_at:      scheduledAt,
    })
    .select("id")
    .single();

  if (error) throw new Error(`enqueueSync failed: ${error.message}`);
  return { enqueued: true, jobId: data.id };
}

// ── Claim ────────────────────────────────────────────────────────────────────

/**
 * Claim the next pending job atomically via the `claim_next_sync_job` RPC.
 * Returns null when no job is ready.
 *
 * This is the only safe way to dequeue under concurrent workers — it uses
 * SELECT FOR UPDATE SKIP LOCKED to avoid double-processing.
 */
export async function claimNextJob(): Promise<TransactionsSyncJob | null> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("claim_next_sync_job");
  if (error) throw new Error(`claimNextJob failed: ${error.message}`);
  // RPC returns the row, or null when nothing matches.
  return (data as unknown as TransactionsSyncJob | null) ?? null;
}

// ── Completion / failure ─────────────────────────────────────────────────────

export async function completeJob(
  jobId: string,
  result: { cursorBefore?: string | null; cursorAfter?: string | null; stats: SyncStats },
): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("transactions_sync_queue")
    .update({
      status:        "completed",
      completed_at:  new Date().toISOString(),
      cursor_before: result.cursorBefore ?? null,
      cursor_after:  result.cursorAfter  ?? null,
      stats:         result.stats as never,
      last_error:    null,
    })
    .eq("id", jobId);
  if (error) throw new Error(`completeJob failed: ${error.message}`);
}

export async function failJob(jobId: string, error: string): Promise<number> {
  const admin = createAdminClient();
  const { data, error: updateError } = await admin
    .from("transactions_sync_queue")
    .update({
      status:     "failed",
      last_error: error,
    })
    .eq("id", jobId)
    .select("attempts")
    .single();
  if (updateError) throw new Error(`failJob failed: ${updateError.message}`);
  return data.attempts;
}

/**
 * Mark a failed job as eligible for retry by setting status back to 'pending'
 * with an exponential back-off delay before it can be claimed again.
 */
export async function rescheduleJob(jobId: string, attempt: number): Promise<void> {
  const admin = createAdminClient();
  // 30 s, 2 min, 8 min back-off
  const delaySeconds = Math.min(30 * Math.pow(4, attempt - 1), 1800);
  const scheduledAt  = new Date(Date.now() + delaySeconds * 1_000).toISOString();

  const { error } = await admin
    .from("transactions_sync_queue")
    .update({
      status:       "pending",
      scheduled_at: scheduledAt,
    })
    .eq("id", jobId);
  if (error) throw new Error(`rescheduleJob failed: ${error.message}`);
}

export async function markJobDeadLetter(jobId: string): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("transactions_sync_queue")
    .update({ status: "dead_letter" })
    .eq("id", jobId);
  if (error) throw new Error(`markJobDeadLetter failed: ${error.message}`);
}

// ── Status getters ────────────────────────────────────────────────────────────

export async function getJob(jobId: string): Promise<TransactionsSyncJob | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("transactions_sync_queue")
    .select("*")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw new Error(`getJob failed: ${error.message}`);
  return data;
}

export async function countJobsByStatus(): Promise<Record<SyncJobStatus, number>> {
  const admin = createAdminClient();
  const statuses: SyncJobStatus[] = ["pending", "processing", "completed", "failed", "dead_letter"];

  const counts: Record<SyncJobStatus, number> = {
    pending: 0, processing: 0, completed: 0, failed: 0, dead_letter: 0,
  };

  await Promise.all(
    statuses.map(async (s) => {
      const { count } = await admin
        .from("transactions_sync_queue")
        .select("id", { count: "exact", head: true })
        .eq("status", s);
      counts[s] = count ?? 0;
    })
  );

  return counts;
}
