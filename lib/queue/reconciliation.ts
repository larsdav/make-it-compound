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
 *      no associated queue job → re-enqueue (skipping Items we no longer
 *      hold, which can only ever be skipped by the worker).
 *
 * This is a BACKSTOP for events that genuinely fell through, not a second
 * sync trigger — every webhook code that doesn't reach PLAID_QUEUE resolves
 * itself in app/api/plaid/webhook/route.ts so it never lands here.
 *
 * Run via POST /api/jobs/reconcile (typically every 15–30 minutes).
 */

import { getEnvAsync } from "@/lib/cf-context";
import { enqueueSync, failJob } from "@/lib/queue/sync-queue";
import { markEventProcessed } from "@/lib/queue/webhook-events";
import { trackedSend } from "@/lib/email";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";

const log = logger.child({ module: "queue.reconciliation" });

/** Item is considered stale this many minutes after its last successful sync. */
export const STALE_SYNC_THRESHOLD_MIN = 360; // 6 hours
/** Backoff for an item that has ATTEMPTED a sync (last_synced_at stamped) but
 *  still has no cursor — i.e. its initial pull never established one. Re-running
 *  it triggers initialSync, which re-pages the full 24-month /transactions/get
 *  window (+ up to $0.10 of Enrich) EVERY time. At the normal 6h cadence a
 *  genuinely-stuck item re-pulls 4×/day forever; 24h bounds that to 1×/day
 *  while still eventually recovering. Never-synced items (last_synced_at IS
 *  NULL) keep the prompt 6h backstop — their re-enqueue is cheap. */
export const STALE_NO_CURSOR_THRESHOLD_MIN = 1_440; // 24 hours
/** Job stuck in 'processing' this long is presumed dead. */
export const STUCK_JOB_THRESHOLD_MIN  = 15;
/** Webhook event stuck in non-terminal state this long is re-enqueued. */
export const STUCK_EVENT_THRESHOLD_MIN = 30;
/** Alert when no Plaid webhook has landed in this many minutes. Set high
 *  enough that quiet overnight windows don't false-positive; the reconcile
 *  cron itself self-heals stale items at 6h, so this is purely an early
 *  warning that the webhook *path* is dead. */
export const WEBHOOK_SILENCE_THRESHOLD_MIN = 180; // 3 hours

export interface ReconciliationResult {
  staleItemsEnqueued:     number;
  stuckJobsReset:         number;
  stuckEventsReenqueued:  number;
  webhookSilenceAlerted:  boolean;
  durationMs:             number;
}

export async function runReconciliation(): Promise<ReconciliationResult> {
  const start = Date.now();

  const [staleItemsEnqueued, stuckJobsReset, stuckEventsReenqueued, webhookSilenceAlerted] = await Promise.all([
    reconcileStaleItems(),
    resetStuckJobs(),
    reenqueueStuckEvents(),
    checkPlaidWebhookSilence(),
  ]);

  const durationMs = Date.now() - start;
  const env = await getEnvAsync().catch(() => null);
  if (env) {
    writeMetric(env, "reconcile.stale_enqueued",   { value: staleItemsEnqueued });
    writeMetric(env, "reconcile.stuck_jobs_reset",  { value: stuckJobsReset });
    writeMetric(env, "reconcile.stuck_events",      { value: stuckEventsReenqueued });
    writeMetric(env, "reconcile.duration_ms",       { value: durationMs });
    if (webhookSilenceAlerted) writeMetric(env, "reconcile.webhook_silence", {});
  }

  return {
    staleItemsEnqueued,
    stuckJobsReset,
    stuckEventsReenqueued,
    webhookSilenceAlerted,
    durationMs,
  };
}

// ── Stale items ──────────────────────────────────────────────────────────────

/**
 * Find active Plaid items with no recent sync and no queued job, then
 * enqueue a reconciliation-triggered sync for each.
 */
async function reconcileStaleItems(): Promise<number> {
  const env = await getEnvAsync();
  const staleBefore         = new Date(Date.now() - STALE_SYNC_THRESHOLD_MIN * 60_000).toISOString();
  const staleNoCursorBefore = new Date(Date.now() - STALE_NO_CURSOR_THRESHOLD_MIN * 60_000).toISOString();

  let items: { item_id: string; user_id: string; last_synced_at: string | null }[] = [];
  try {
    const res = await env.DB_CORE
      .prepare(
        // Three buckets:
        //   • never synced (last_synced_at IS NULL) → enqueue now (cheap first pull)
        //   • healthy (cursor present) → 6h staleness
        //   • attempted-but-no-cursor (cursor IS NULL, already stamped) → 24h
        //     backoff, so a stuck item doesn't re-pull the full history every 6h
        `SELECT item_id, user_id, last_synced_at FROM plaid_items
         WHERE status = 'active'
           AND item_id NOT LIKE 'demo-%'
           AND (
             last_synced_at IS NULL
             OR (cursor IS NOT NULL AND last_synced_at < ?)
             OR (cursor IS NULL     AND last_synced_at < ?)
           )
         LIMIT 100`,
      )
      .bind(staleBefore, staleNoCursorBefore)
      .all<{ item_id: string; user_id: string; last_synced_at: string | null }>();
    items = res.results ?? [];
  } catch (err) {
    log.error("stale_items_query_failed", { err });
    return 0;
  }

  if (items.length === 0) return 0;

  // enqueueSync() coalesces if a pending/processing job already exists for
  // the item, so parallelism is safe. Sequential awaits previously made 100
  // stale items into 100 serial D1 round-trips.
  const results = await Promise.all(
    items.map((item) =>
      enqueueSync({
        plaidItemId: item.item_id,
        userId:      item.user_id,
        trigger:     "reconciliation",
      }).catch(() => ({ enqueued: false })),
    ),
  );
  return results.filter((r) => r.enqueued).length;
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
  const env = await getEnvAsync();
  const cutoff = new Date(Date.now() - STUCK_JOB_THRESHOLD_MIN * 60_000).toISOString();

  let stuck: { id: string }[] = [];
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id FROM transactions_sync_queue
         WHERE status = 'processing' AND started_at < ?
         LIMIT 100`,
      )
      .bind(cutoff)
      .all<{ id: string }>();
    stuck = res.results ?? [];
  } catch (err) {
    log.error("stuck_jobs_query_failed", { err });
    return 0;
  }
  if (stuck.length === 0) return 0;

  await Promise.all(
    stuck.map((job) =>
      failJob(job.id, "stuck_in_processing_reset_by_reconciliation").catch((err) => {
        log.error("fail_job_failed_during_reset", { err, jobId: job.id });
        return 0;
      }),
    ),
  );
  return stuck.length;
}

// ── Stuck webhook events ─────────────────────────────────────────────────────

/**
 * Webhook events that arrived but never made it onto the queue (e.g. the
 * webhook handler crashed after recording but before enqueueing). Find them
 * and re-enqueue.
 */
async function reenqueueStuckEvents(): Promise<number> {
  const env = await getEnvAsync();
  const cutoff = new Date(Date.now() - STUCK_EVENT_THRESHOLD_MIN * 60_000).toISOString();

  let stuck: { id: string; item_id: string | null }[] = [];
  try {
    const res = await env.DB_AUDIT
      .prepare(
        `SELECT id, item_id FROM webhook_events
         WHERE status IN ('received','processing')
           AND received_at < ?
           AND item_id IS NOT NULL
         LIMIT 100`,
      )
      .bind(cutoff)
      .all<{ id: string; item_id: string | null }>();
    stuck = res.results ?? [];
  } catch (err) {
    log.error("stuck_events_query_failed", { err });
    return 0;
  }
  if (stuck.length === 0) return 0;

  const withItem = stuck.filter((e): e is { id: string; item_id: string } => !!e.item_id);
  if (withItem.length === 0) return 0;

  // Skip Items we no longer hold an access_token for. Enqueueing those is
  // pure churn: the worker claims the job, finds no plaid_items row, logs
  // `plaid_item_not_found_skip` and marks the event processed — one wasted
  // round trip per delivery, repeated for as long as Plaid keeps pushing
  // (prod item qkbdQvxE… did this 56 times between 2026-05-30 and 07-27).
  // Resolving them here instead ends the loop and, unlike the enqueue path,
  // surfaces the orphan under a single greppable warning.
  //
  // Fails OPEN: a DB_CORE read error yields null and we enqueue everything,
  // exactly as before — a transient lookup failure must never be read as
  // "we don't own this Item" and silently swallow a real event.
  const known = await knownPlaidItemIds(withItem.map((e) => e.item_id));
  const actionable = known ? withItem.filter((e) => known.has(e.item_id)) : withItem;
  const orphaned   = known ? withItem.filter((e) => !known.has(e.item_id)) : [];

  if (orphaned.length > 0) {
    log.warn("orphaned_item_webhook_events", {
      count:   orphaned.length,
      itemIds: [...new Set(orphaned.map((e) => e.item_id))],
    });
    await Promise.all(
      orphaned.map((e) =>
        markEventProcessed(e.id).catch((err) =>
          log.warn("orphan_event_mark_failed", { eventId: e.id, itemId: e.item_id, err }),
        ),
      ),
    );
  }

  const results = await Promise.all(
    actionable.map((event) =>
      enqueueSync({
        plaidItemId:    event.item_id,
        trigger:        "reconciliation",
        webhookEventId: event.id,
      }).catch(() => ({ enqueued: false })),
    ),
  );
  return results.filter((r) => r.enqueued).length;
}

/**
 * Which of `itemIds` we still hold a plaid_items row (and therefore an
 * access_token) for. Returns null if the lookup itself failed, so callers can
 * distinguish "definitely not ours" from "couldn't tell" and fail open.
 *
 * Single IN query — the caller's set is bounded by reenqueueStuckEvents'
 * LIMIT 100, well under D1's variable ceiling.
 */
async function knownPlaidItemIds(itemIds: string[]): Promise<Set<string> | null> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return new Set();
  const env = await getEnvAsync();
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT item_id FROM plaid_items WHERE item_id IN (${unique.map(() => "?").join(",")})`,
      )
      .bind(...unique)
      .all<{ item_id: string }>();
    return new Set((res.results ?? []).map((r) => r.item_id));
  } catch (err) {
    log.error("known_items_query_failed", { err });
    return null;
  }
}

// ── Plaid webhook silence detector ───────────────────────────────────────────

/**
 * Alert if Plaid hasn't delivered any webhook in WEBHOOK_SILENCE_THRESHOLD_MIN.
 *
 * Why this matters: Plaid pushes SYNC_UPDATES_AVAILABLE roughly every time it
 * detects new transactions at the bank (≈ every 4–6h per item across the
 * whole population). Total silence across all active items for 3h is the
 * first signal that our webhook endpoint, signature verification, or DNS is
 * broken — long before any individual item trips the 6h staleness gate.
 *
 * Production-only: the dev consumer worker runs this same every-30-min cron
 * and shares `ADMIN_ALERT_EMAIL` with prod, but runs `PLAID_ENV=sandbox` where no
 * real webhook traffic flows — so leaving it on fired a SECOND, meaningless
 * "No Plaid webhooks in N min" email alongside the prod one (2026-06-15). We
 * gate on PLAID_ENV so only the production pipeline alerts.
 *
 * Suppressed when there are no active Plaid items (no traffic expected).
 * Seeded demo items (`item_id LIKE 'demo-%'`, inserted by scripts/seed-demo.ts)
 * are excluded from the active count: they're fake tokens that never produce
 * real Plaid webhooks, so counting them would false-fire this alert forever in
 * any env that has the demo loaded.
 *
 * Dedup: a KV key `alert:webhook_silence:plaid` with 24h TTL prevents the
 * alert from re-firing every 30 min during a sustained outage. When webhooks
 * resume, the next check sees recent activity and the key naturally expires.
 *
 * Returns true iff an alert was sent on this invocation.
 */
async function checkPlaidWebhookSilence(): Promise<boolean> {
  const env = await getEnvAsync();

  // Only the production pipeline produces real Plaid webhook traffic. The dev
  // worker (PLAID_ENV=sandbox) would otherwise fire a duplicate silence alert
  // to the shared ADMIN_ALERT_EMAIL with a meaningless minutes-since number.
  if (env.PLAID_ENV !== "production") return false;

  const activeItems = await env.DB_CORE
    .prepare("SELECT COUNT(*) AS n FROM plaid_items WHERE status = 'active' AND item_id NOT LIKE 'demo-%'")
    .first<{ n: number }>()
    .catch(() => null);
  if (!activeItems || (activeItems.n ?? 0) === 0) return false;

  const latest = await env.DB_AUDIT
    .prepare(
      "SELECT received_at FROM webhook_events " +
      "WHERE source = 'plaid' ORDER BY received_at DESC LIMIT 1",
    )
    .first<{ received_at: string }>()
    .catch(() => null);

  const cutoffMs = Date.now() - WEBHOOK_SILENCE_THRESHOLD_MIN * 60_000;
  const latestMs = latest ? Date.parse(latest.received_at) : 0;
  if (latestMs >= cutoffMs) return false;

  const kv = env.KV_CACHE;
  const dedupKey = "alert:webhook_silence:plaid";
  if (kv) {
    // Fail closed: a KV read failure during a CF partial outage previously
    // returned null, which let the alert re-fire every 30 min for the full
    // outage window. Treating an unreadable dedup key as "already fired"
    // means we miss the FIRST alert in that exact failure mode, but never
    // spam the admin inbox while we can't reliably dedupe.
    let alreadyFired: string | null = null;
    let dedupReadable = true;
    try {
      alreadyFired = await kv.get(dedupKey);
    } catch (err) {
      dedupReadable = false;
      log.warn("dedup_kv_read_failed", { err });
    }
    if (alreadyFired || !dedupReadable) return false;
  }

  const recipient = env.ADMIN_ALERT_EMAIL;
  if (!recipient) {
    log.warn("admin_alert_email_not_set");
    return false;
  }

  const silenceMin = latest
    ? Math.round((Date.now() - latestMs) / 60_000)
    : null;
  const lastSeenText = latest
    ? `${silenceMin} min ago (${latest.received_at})`
    : "never (no Plaid webhooks ever recorded)";
  const activeCount = activeItems.n ?? 0;

  const subject = `[alert] No Plaid webhooks in ${silenceMin ?? "any"} min`;
  const html = `
<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#11281F">
  <h2 style="color:#b91c1c;margin:0 0 12px">Plaid webhook silence</h2>
  <p style="font-size:14px;line-height:1.6;color:#5B7567">
    No Plaid webhook has landed in <strong>${WEBHOOK_SILENCE_THRESHOLD_MIN} min</strong>,
    but <strong>${activeCount.toLocaleString()}</strong> active Plaid Item(s) should
    be producing traffic. Most likely the webhook endpoint, signature verification,
    or DNS is broken — investigate before the 6h stale-item self-heal kicks in.
  </p>
  <table style="width:100%;font-size:13px;border-collapse:collapse;margin:16px 0">
    <tr><td style="padding:4px 0;color:#5B7567">Last webhook</td><td style="padding:4px 0">${lastSeenText}</td></tr>
    <tr><td style="padding:4px 0;color:#5B7567">Active items</td><td style="padding:4px 0">${activeCount.toLocaleString()}</td></tr>
    <tr><td style="padding:4px 0;color:#5B7567">Threshold</td><td style="padding:4px 0">${WEBHOOK_SILENCE_THRESHOLD_MIN} min</td></tr>
  </table>
  <p style="font-size:12px;color:#A8B5AF;border-top:1px solid #E7E3D6;padding-top:12px;margin-top:24px">
    Check: <code>wrangler tail</code> on the main worker for /api/plaid/webhook POSTs,
    the Plaid Dashboard → Team Settings → Webhooks for recent delivery failures,
    and recent rows in <code>webhook_events</code> for status='failed'.
    This alert re-fires at most once per 24h.
  </p>
</div>`.trim();

  try {
    await trackedSend({ to: recipient, subject, html });
  } catch (err) {
    log.error("webhook_silence_email_failed", { err });
    return false;
  }

  if (kv) {
    await kv
      .put(dedupKey, new Date().toISOString(), { expirationTtl: 24 * 60 * 60 })
      .catch(() => undefined);
  }
  return true;
}
