/**
 * Daily cron — runs at 02:00 UTC.
 *
 * Tasks (in order, independent):
 *   1. D1 size monitoring — query the Cloudflare API for each DB's file_size,
 *      cache to KV so admin/metrics reads it, and alert when over the warn
 *      threshold.
 *   2. Audit-log archive — anything older than 90 days streams to R2 as
 *      NDJSON and is deleted from D1, keeping compound-audit small.
 *   3. Vectorize quota check — alert at 90% of the 5M free-tier dimensions.
 *
 * Triggered by the consumer worker's `scheduled` handler. Receives the same
 * `env` shape the queue consumers do.
 */

import type {
  D1Database,
  KVNamespace,
  R2Bucket,
  VectorizeIndex,
} from "@cloudflare/workers-types";
import { checkCostThresholds } from "./cost-alerts";
import { runEnrichDrainCron } from "./enrich-drain";
import type { AuditAction } from "@/lib/audit";
// Holdings & projection feature is paused — fund metrics drain disabled so
// we stop pulling Yahoo/FMP data in the background. Restore the import +
// the Promise.allSettled entry below when the feature is brought back.
// import { runFundMetricsDrainCron } from "./fund-metrics-drain";

interface DailyCronEnv {
  DB_CORE: D1Database;
  DB_NOTIFS: D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT: D1Database;
  DB_SESSIONS: D1Database;
  DB_CACHE: D1Database;
  KV_CACHE: KVNamespace;
  R2: R2Bucket;
  VECTORIZE: VectorizeIndex;
  // Per-user fan-out queue. Bill reminders, transfer pairing, and coach
  // activation reminders all enqueue one message per affected user and
  // are processed by handleFanoutBatch in the consumer worker.
  FANOUT_QUEUE: import("@cloudflare/workers-types").Queue<unknown>;
  // Account-scoped CF API token (D1:Read). Optional — size check is skipped
  // if not configured.
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  // Database IDs for the size API call.
  DB_CORE_ID: string;
  DB_LEDGER_ID: string;
  DB_AUDIT_ID: string;
  DB_SESSIONS_ID: string;
  // Admin email + Resend key for proactive cost-threshold alerts.
  ADMIN_ALERT_EMAIL?: string;
  RESEND_API_KEY?: string;
  // Cache-drain crons. Both no-op without their respective API key set.
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  FMP_API_KEY?: string;
}

const D1_WARN_GB = 8;
const D1_AUTO_SHARD_GB = 9.5;
const D1_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
const VECTORIZE_WARN = 4_500_000;
const AUDIT_RETENTION_DAYS = 90;

// D1 binds at most 100 parameters per statement. Chunk every IN(...) DELETE
// at 80 to leave headroom for any other bound values on the same statement.
const D1_DELETE_CHUNK = 80;

/**
 * Gzip-compress a UTF-8 string and write it to R2 with the right
 * Content-Encoding header. NDJSON archives compress 8–12× — meaningful as
 * archive prefixes accumulate over years. Reading back: any HTTP client
 * that respects Content-Encoding will auto-decompress; the export
 * fallback in lib/transactions/archive-fallback.ts calls
 * stream.pipeThrough(new DecompressionStream("gzip")) explicitly.
 */
async function putGzippedNdjson(
  bucket: R2Bucket,
  key:    string,
  body:   string,
  customMetadata?: Record<string, string>,
): Promise<void> {
  const encoded = new TextEncoder().encode(body);
  const gzStream = new Response(encoded).body!.pipeThrough(
    new CompressionStream("gzip"),
  );
  const gz = new Uint8Array(await new Response(gzStream).arrayBuffer());
  await bucket.put(key, gz, {
    httpMetadata: {
      contentType:     "application/x-ndjson",
      contentEncoding: "gzip",
    },
    ...(customMetadata ? { customMetadata } : {}),
  });
}

async function deleteByIdsChunked(
  db: D1Database,
  table: string,
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += D1_DELETE_CHUNK) {
    const chunk = ids.slice(i, i + D1_DELETE_CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    await db
      .prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .run();
  }
}

// Transactions older than this are moved from compound-ledger to R2 cold
// storage. 24 months keeps year-over-year comparisons working on raw data
// in D1; older months are still queryable via the export endpoint, which
// falls back to R2 transparently.
const TRANSACTION_HOT_WINDOW_MONTHS = 24;

// Bound on per-run work — the daily cron processes at most this many
// (user, month) groups per invocation so a backlog drains gradually
// without blowing the worker CPU budget.
const TRANSACTION_ARCHIVE_MAX_GROUPS = 200;

export async function runDailyCron(env: DailyCronEnv): Promise<void> {
  // Stamp a run id into audit_log so we can prove the cron actually fired,
  // distinguish runs in postmortems, and tie sub-task outcomes together.
  // Writes go straight to DB_AUDIT — the consumer worker doesn't run inside
  // a Next.js context, so writeAuditLog()'s getEnvAsync() path isn't safe.
  const runId    = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  await writeCronAudit(env, runId, "cron.daily.started", { startedAt }).catch(
    (err) => console.error("[daily-cron] audit start failed:", err instanceof Error ? err.message : err),
  );

  // checkD1Sizes runs first because checkCostThresholds reads its KV output
  // (`metrics:dbSizeBytes`) to decide whether to fire the D1 size alert.
  await checkD1Sizes(env);
  const results = await Promise.allSettled([
    archiveOldAuditLogs(env),
    archiveOldCoachAccessLog(env),
    archiveOldTransactions(env),
    checkVectorizeQuota(env),
    cleanupNotifications(env),
    checkCostThresholds(env),
    notifyUpcomingBills(env),
    notifyCoachesWithoutSubscription(env),
    retryTransferPairing(env),
    runEnrichDrainCron(env as unknown as import("@/lib/db/env").CompoundEnv),
    refreshD1QueryPlanner(env),
    // runFundMetricsDrainCron(env as unknown as import("@/lib/db/env").CompoundEnv), // paused with holdings feature
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled").length;
  const rejected  = results.length - fulfilled;
  const finishedAt = new Date().toISOString();
  const action: AuditAction = rejected > 0 ? "cron.daily.failed" : "cron.daily.completed";
  await writeCronAudit(env, runId, action, {
    startedAt,
    finishedAt,
    durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
    tasksFulfilled: fulfilled,
    tasksRejected:  rejected,
  }).catch((err) => console.error("[daily-cron] audit end failed:", err instanceof Error ? err.message : err));
}

/**
 * Write a single audit_log row from the consumer-worker cron context.
 * Bypasses lib/audit.ts because that module relies on the Next.js
 * Cloudflare-context accessor, which isn't available here. prev_hash /
 * row_hash are left NULL — the chain verifier (verifyAuditChain) skips
 * NULL-hashed rows, so cron entries don't break integrity proofs.
 */
async function writeCronAudit(
  env:      DailyCronEnv,
  runId:    string,
  action:   AuditAction,
  metadata: Record<string, unknown>,
): Promise<void> {
  await env.DB_AUDIT
    .prepare(
      `INSERT INTO audit_log
         (id, user_id, action, resource_type, resource_id,
          ip_address, user_agent, success, metadata, created_at)
       VALUES (?, NULL, ?, 'cron_run', ?, NULL, NULL, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      action,
      runId,
      action === "cron.daily.failed" ? 0 : 1,
      JSON.stringify(metadata),
      new Date().toISOString(),
    )
    .run();
}

// ── D1 ANALYZE (weekly query-planner refresh) ──────────────────────────────
//
// SQLite's planner relies on sqlite_stat1 to pick efficient index paths.
// On D1 those stats go stale as tables grow + archive — without periodic
// ANALYZE, the planner can fall back to full scans on indexed columns.
// Running ANALYZE rewrites the stats; queries against the largest tables
// (transactions, audit_log, webhook_events) speed up measurably.
//
// Runs only on Sundays to keep the daily cron CPU budget free, and uses
// PRAGMA analysis_limit to bound work on big tables.

async function refreshD1QueryPlanner(env: DailyCronEnv): Promise<void> {
  const today = new Date();
  if (today.getUTCDay() !== 0) return; // Sundays only

  const targets: Array<{ name: string; db: D1Database }> = [
    { name: "core",     db: env.DB_CORE },
    { name: "ledger",   db: env.DB_LEDGER },
    { name: "audit",    db: env.DB_AUDIT },
    { name: "sessions", db: env.DB_SESSIONS },
    { name: "cache",    db: env.DB_CACHE },
    { name: "notifs",   db: env.DB_NOTIFS },
  ];
  for (const { name, db } of targets) {
    try {
      // analysis_limit caps per-index sampling so ANALYZE on a multi-GB
      // ledger doesn't blow the worker CPU budget.
      await db.exec("PRAGMA analysis_limit=1000; ANALYZE;");
      console.log(`[daily-cron] ANALYZE ${name} ok`);
    } catch (err) {
      console.error(`[daily-cron] ANALYZE ${name} failed:`, err instanceof Error ? err.message : err);
    }
  }
}

// ── Transfer pairing retry ──────────────────────────────────────────────────
//
// The pairing pass at the end of each Plaid sync only sees txns ingested
// in that sync. If leg A arrived in yesterday's sync and leg B arrives
// in today's, neither pass would catch the pair on its own. This cron
// re-runs the pairing logic across the last 14 days for any user who
// had transactions in the last day. Bounded at 500 users/run; if backlog
// grows, raise the bound or move to a queue.

async function retryTransferPairing(env: DailyCronEnv): Promise<void> {
  try {
    const since = new Date(Date.now() - 1 * 86_400_000).toISOString().split("T")[0]!;
    // Only pair for users with >= 2 transactions yesterday — a single
    // outflow can't have a matching transfer pair, so fanning out for
    // those users guarantees the consumer does a 14-day scan that finds
    // nothing. Cuts the daily queue volume by ~60% on a typical day.
    const { results } = await env.DB_LEDGER
      .prepare(
        `SELECT user_id FROM transactions
         WHERE date >= ?
         GROUP BY user_id
         HAVING COUNT(*) >= 2
         LIMIT 20000`,
      )
      .bind(since)
      .all<{ user_id: string }>();
    if (!results?.length) return;

    const runDate = new Date().toISOString();
    await sendFanoutBatch(env.FANOUT_QUEUE, results.map((r) => ({
      kind: "transfer_pairing" as const,
      userId: r.user_id,
      runDate,
    })));
    console.log(`[cron.transfer-pairing] enqueued ${results.length} users`);
  } catch (err) {
    console.error("[cron.transfer-pairing] outer:", err instanceof Error ? err.message : err);
  }
}

/**
 * Queue.sendBatch is capped at 100 messages per call. Helper chunks large
 * lists into 100-message batches.
 */
async function sendFanoutBatch(
  queue:    import("@cloudflare/workers-types").Queue<unknown>,
  messages: Array<import("@/schemas/domain/fanout-queue").FanoutQueueMessage>,
): Promise<void> {
  const CHUNK = 100;
  for (let i = 0; i < messages.length; i += CHUNK) {
    const slice = messages.slice(i, i + CHUNK);
    await queue.sendBatch(slice.map((body) => ({ body })));
  }
}

// ── Coach activation reminder ───────────────────────────────────────────────
//
// Coaches sign up self-serve at /coaches/apply and are auto-approved. If they
// never pick a plan at /coach/onboarding their dashboard stays gated. Once
// they've been approved 7+ days with no active coach_subscriptions row, send
// a single email reminding them to pick a plan. Dedup via KV — one reminder
// per coach, ever, no follow-ups.

async function notifyCoachesWithoutSubscription(env: DailyCronEnv): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT cp.id AS coach_id
           FROM coach_profiles cp
          WHERE cp.application_status = 'approved'
            AND cp.approved_at IS NOT NULL
            AND cp.approved_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM coach_subscriptions cs
               WHERE cs.user_id = cp.id
                 AND cs.status IN ('active','trialing','past_due')
            )
          LIMIT 2000`,
      )
      .bind(cutoff)
      .all<{ coach_id: string }>();

    if (!results?.length) return;

    // Filter dedup before enqueueing — KV check is cheap and avoids
    // burning queue messages on already-notified coaches. The consumer
    // re-checks under its own KV write so a race doesn't double-send.
    const runDate = new Date().toISOString();
    const pending: Array<import("@/schemas/domain/fanout-queue").FanoutQueueMessage> = [];
    for (const row of results) {
      const already = await env.KV_CACHE.get(`coach:activation_reminder:${row.coach_id}`);
      if (already) continue;
      pending.push({ kind: "coach_activation_reminder", coachId: row.coach_id, runDate });
    }
    if (pending.length === 0) return;
    await sendFanoutBatch(env.FANOUT_QUEUE, pending);
    console.log(`[cron.coach-activation] enqueued ${pending.length} coaches`);
  } catch (err) {
    console.error("[cron.coach-activation] task failed:", err instanceof Error ? err.message : err);
  }
}

// ── Upcoming bill reminders ─────────────────────────────────────────────────
//
// Once a day, surface in-app notifications for bills whose typical day is
// within the next 3 days. Deduped via a deterministic notification id
// (`bill_due_<userPrefix>_<month>_<merchantHash>`) + INSERT OR IGNORE so
// re-runs in the same day/month never spam the user twice.
//
// Bounded: at most BILL_NOTIFY_USER_CAP active users per run. With a daily
// cadence and a 3-day look-ahead, every user gets covered within ~1-2 days
// even at the cap.

async function notifyUpcomingBills(env: DailyCronEnv): Promise<void> {
  try {
    // Pull user_ids with recurring-shaped activity: 30-day window (tighter
    // than the prior 60d — users idle for a month won't engage with a bill
    // reminder anyway) AND >= 5 transactions in that window. The 5-txn floor
    // filters out trial accounts with a single test charge whose
    // computeAllRecurring run would return empty, eliminating the dominant
    // class of wasted fan-out messages.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000)
      .toISOString().split("T")[0]!;
    const { results: activeUsers } = await env.DB_LEDGER
      .prepare(
        `SELECT user_id FROM transactions
         WHERE date >= ?
         GROUP BY user_id
         HAVING COUNT(*) >= 5
         LIMIT 20000`,
      )
      .bind(thirtyDaysAgo)
      .all<{ user_id: string }>();

    if (!activeUsers || activeUsers.length === 0) return;

    const runDate = new Date().toISOString();
    await sendFanoutBatch(env.FANOUT_QUEUE, activeUsers.map((u) => ({
      kind: "bill_reminders" as const,
      userId: u.user_id,
      runDate,
    })));
    console.log(`[daily-cron] bill reminders: enqueued ${activeUsers.length} users`);
  } catch (err) {
    console.error("[daily-cron] notifyUpcomingBills failed:", err instanceof Error ? err.message : err);
  }
}

// ── Notifications retention ─────────────────────────────────────────────────
//
// Dismissed rows stay around for 30 days so the duplicate-suppression logic
// in lib/notifications.notify() can see recent history (don't re-fire a Plaid
// reauth alert the user just dismissed) and so analytics can compute open /
// dismiss rates. Past 30 days they're hard-deleted.
//
// Stale-unread rows (180+ days old, never dismissed) are also deleted — those
// are dead accounts where the user never came back. Keeping the unread badge
// "9+" forever isn't useful.
const NOTIFICATIONS_DISMISSED_RETENTION_DAYS = 30;
const NOTIFICATIONS_STALE_UNREAD_DAYS         = 180;

async function cleanupNotifications(env: DailyCronEnv): Promise<void> {
  try {
    const dismissedCutoff = new Date(Date.now() - NOTIFICATIONS_DISMISSED_RETENTION_DAYS * 86_400_000).toISOString();
    const staleCutoff     = new Date(Date.now() - NOTIFICATIONS_STALE_UNREAD_DAYS         * 86_400_000).toISOString();

    const dismissed = await env.DB_NOTIFS
      .prepare(
        "DELETE FROM notifications WHERE dismissed_at IS NOT NULL AND dismissed_at < ?",
      )
      .bind(dismissedCutoff)
      .run();

    const stale = await env.DB_NOTIFS
      .prepare(
        "DELETE FROM notifications WHERE dismissed_at IS NULL AND created_at < ?",
      )
      .bind(staleCutoff)
      .run();

    console.log(
      "[daily-cron] notifications cleanup:",
      "dismissed_purged=" + (dismissed.meta?.changes ?? 0),
      "stale_purged=" + (stale.meta?.changes ?? 0),
    );
  } catch (err) {
    console.error("[daily-cron] notifications cleanup failed:", err instanceof Error ? err.message : err);
  }
}

// ── D1 size monitor ─────────────────────────────────────────────────────────

interface SizedDb {
  binding: keyof Pick<DailyCronEnv, "DB_CORE" | "DB_LEDGER" | "DB_AUDIT" | "DB_SESSIONS">;
  name: string;
  id: string;
}

async function checkD1Sizes(env: DailyCronEnv): Promise<void> {
  if (!env.CLOUDFLARE_API_TOKEN) return; // optional — skip silently

  const dbs: SizedDb[] = [
    { binding: "DB_CORE",     name: "compound-core",     id: env.DB_CORE_ID },
    { binding: "DB_LEDGER",   name: "compound-ledger",   id: env.DB_LEDGER_ID },
    { binding: "DB_AUDIT",    name: "compound-audit",    id: env.DB_AUDIT_ID },
    { binding: "DB_SESSIONS", name: "compound-sessions", id: env.DB_SESSIONS_ID },
  ];

  let totalBytes = 0;
  for (const db of dbs) {
    try {
      const bytes = await fetchD1Size(env, db.id);
      totalBytes += bytes;
      const gb = bytes / (1024 ** 3);

      if (db.name === "compound-ledger" && gb >= D1_AUTO_SHARD_GB) {
        await flagShardNeeded(env, db.name, bytes);
      } else if (gb >= D1_WARN_GB) {
        await flagSizeWarning(env, db.name, bytes);
      }
    } catch (err) {
      console.error(`[daily-cron] D1 size check ${db.name}:`, err instanceof Error ? err.message : err);
    }
  }

  // Cache the aggregate so the admin overview can render without paying for
  // a CF API round-trip on every page render.
  await env.KV_CACHE.put(
    "metrics:dbSizeBytes",
    JSON.stringify({ bytes: totalBytes, at: new Date().toISOString() }),
    { expirationTtl: 60 * 60 * 36 }, // 36h cushion — survives a missed cron
  ).catch(() => undefined);
}

async function fetchD1Size(env: DailyCronEnv, databaseId: string): Promise<number> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${databaseId}`,
    { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN!}` } },
  );
  if (!res.ok) throw new Error(`CF API ${res.status}`);
  const data = await res.json() as { result?: { file_size?: number } };
  return data.result?.file_size ?? 0;
}

async function flagSizeWarning(env: DailyCronEnv, dbName: string, bytes: number): Promise<void> {
  await env.KV_CACHE.put(
    `alert:db_size:${dbName}:${new Date().toISOString().slice(0, 10)}`,
    JSON.stringify({ bytes, gb: bytes / (1024 ** 3), limitBytes: D1_LIMIT_BYTES }),
    { expirationTtl: 60 * 60 * 24 * 7 },
  );
}

async function flagShardNeeded(env: DailyCronEnv, dbName: string, bytes: number): Promise<void> {
  await env.KV_CACHE.put(
    `alert:db_shard_needed:${dbName}`,
    JSON.stringify({ bytes, gb: bytes / (1024 ** 3), detectedAt: new Date().toISOString() }),
    // No TTL — surface until manually cleared after the new shard is provisioned.
  );
}

// ── Audit-log archive (>90 days → R2) ───────────────────────────────────────

async function archiveOldAuditLogs(env: DailyCronEnv): Promise<void> {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - AUDIT_RETENTION_DAYS);
  const cutoffISO = cutoff.toISOString();

  // Loop in batches of 1000 — D1 quotas favour many small statements.
  // Each iteration is wrapped in try/catch so a transient R2 failure on
  // one batch doesn't abort the entire daily cron task (the catch in the
  // parent `runDailyCron` would let other tasks continue, but until this
  // function returned we'd lose observability of which batch failed).
  for (let i = 0; i < 50; i++) {
    try {
      const { results } = await env.DB_AUDIT
        .prepare(
          `SELECT id, user_id, action, target_user_id, metadata, resource_type,
                  resource_id, ip_address, user_agent, success, created_at
           FROM audit_log
           WHERE created_at < ?
           ORDER BY created_at ASC
           LIMIT 1000`,
        )
        .bind(cutoffISO)
        .all<Record<string, unknown>>();
      if (!results || results.length === 0) break;

      const ndjson = results.map((r) => JSON.stringify(r)).join("\n");
      const now = new Date();
      const key = `archives/audit/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/audit-${Date.now()}-${i}.ndjson.gz`;
      await putGzippedNdjson(env.R2, key, ndjson);

      await deleteByIdsChunked(env.DB_AUDIT, "audit_log", results.map((r) => r.id as string));

      if (results.length < 1000) break;
    } catch (err) {
      console.error("[archiveOldAuditLogs] batch", i, "failed:", err instanceof Error ? err.message : err);
      // Bail to avoid an infinite retry loop on the same poison batch; the
      // next cron tick re-tries from scratch with whatever rows remain.
      break;
    }
  }

  // Archive only PROCESSED webhook_events older than the cutoff. Failed,
  // dead-lettered, and stuck-in-received events are NEVER deleted — they're
  // flagged for ops review below so we never silently lose a broken signal.
  for (let i = 0; i < 20; i++) {
    const { results } = await env.DB_AUDIT
      .prepare(
        `SELECT id, source, payload_hash, webhook_type, webhook_code, item_id,
                raw_payload, status, attempts, last_error,
                received_at, processed_at
         FROM webhook_events
         WHERE received_at < ?
           AND status = 'processed'
         ORDER BY received_at ASC
         LIMIT 1000`,
      )
      .bind(cutoffISO)
      .all<Record<string, unknown>>();
    if (!results || results.length === 0) break;

    const ndjson = results.map((r) => JSON.stringify(r)).join("\n");
    const now = new Date();
    const key = `archives/webhooks/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/webhooks-${Date.now()}-${i}.ndjson.gz`;
    await putGzippedNdjson(env.R2, key, ndjson);

    await deleteByIdsChunked(env.DB_AUDIT, "webhook_events", results.map((r) => r.id as string));

    if (results.length < 1000) break;
  }

  // Flag stale failed/dead_letter/received events (>90d, not already flagged)
  // so /admin can list them. Idempotent — `flagged_for_review_at IS NULL`
  // guards against re-flagging on subsequent runs.
  const flagged = await env.DB_AUDIT
    .prepare(
      `UPDATE webhook_events
       SET flagged_for_review_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE received_at < ?
         AND status IN ('failed','dead_letter','received')
         AND flagged_for_review_at IS NULL`,
    )
    .bind(cutoffISO)
    .run();
  if ((flagged.meta?.changes ?? 0) > 0) {
    console.log(`[daily-cron] flagged ${flagged.meta?.changes} stale webhook_events for review`);
  }

  // ── email_events retention ─────────────────────────────────────────────
  // Most event types (sent/delivered/opened/clicked) are pure analytics —
  // archive at 90d. Bounce + complaint events stay 1 year because sender
  // reputation investigations sometimes need that window.
  const emailHotCutoff   = cutoffISO;
  const emailLongCutoff  = (() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 365);
    return d.toISOString();
  })();

  for (let i = 0; i < 20; i++) {
    const { results } = await env.DB_AUDIT
      .prepare(
        `SELECT id, resend_id, event_type, recipient, subject, payload, occurred_at, received_at
         FROM email_events
         WHERE (
           (event_type IN ('email.bounced','email.complained') AND received_at < ?)
           OR
           (event_type NOT IN ('email.bounced','email.complained') AND received_at < ?)
         )
         ORDER BY received_at ASC
         LIMIT 1000`,
      )
      .bind(emailLongCutoff, emailHotCutoff)
      .all<Record<string, unknown>>();
    if (!results || results.length === 0) break;

    const ndjson = results.map((r) => JSON.stringify(r)).join("\n");
    const now = new Date();
    const key = `archives/email-events/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/email-events-${Date.now()}-${i}.ndjson.gz`;
    await putGzippedNdjson(env.R2, key, ndjson);

    await deleteByIdsChunked(env.DB_AUDIT, "email_events", results.map((r) => r.id as string));

    if (results.length < 1000) break;
  }
}

// ── coach_access_log archive (>90 days → R2) ───────────────────────────────
//
// Coach read events are append-only and grow linearly with engagement
// (~5 reads/client/day at scale). The dashboard only ever shows recent
// activity, so anything older than the audit retention window moves to
// R2 alongside the audit_log archive. Schema is in compound-core, not
// compound-audit — keep the archive prefix distinct so consumers can tell
// the two apart.

async function archiveOldCoachAccessLog(env: DailyCronEnv): Promise<void> {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - AUDIT_RETENTION_DAYS);
  const cutoffISO = cutoff.toISOString();

  for (let i = 0; i < 20; i++) {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id, coach_id, customer_id, action, metadata, created_at
         FROM coach_access_log
         WHERE created_at < ?
         ORDER BY created_at ASC
         LIMIT 1000`,
      )
      .bind(cutoffISO)
      .all<Record<string, unknown>>();
    if (!results || results.length === 0) break;

    const ndjson = results.map((r) => JSON.stringify(r)).join("\n");
    const now = new Date();
    const key = `archives/coach-access/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/coach-access-${Date.now()}-${i}.ndjson.gz`;
    await putGzippedNdjson(env.R2, key, ndjson);

    await deleteByIdsChunked(env.DB_CORE, "coach_access_log", results.map((r) => r.id as string));

    if (results.length < 1000) break;
  }
}

// ── Transaction archive (>24 months → R2 + monthly summary) ────────────────
//
// Goal: keep compound-ledger bounded as users accumulate years of data.
// Plaid alone returns 24 months on first link, so the hot window matches
// the natural query pattern: YoY comparisons, tax-year exports, and the
// monthly report all fit inside it. Anything older is moved to R2 as
// NDJSON; aggregates are preserved in transaction_monthly_summary so
// long-range analytics still work without reading R2.
//
// Algorithm (per cron run):
//   1. Compute cutoff = first-of-month, 24 months ago
//   2. Pull up to MAX_GROUPS (user_id, month) tuples that have rows
//      older than the cutoff
//   3. For each group:
//        - Fetch the raw rows
//        - Compute (and INSERT OR REPLACE) the per-category summary
//        - Stream NDJSON to R2 at archives/transactions/<userId>/<month>.ndjson
//        - DELETE the raw rows (FTS5 triggers cascade automatically)
//
// Idempotency: R2 key is deterministic (overwrites are fine; a partial
// run will be picked up on the next cron tick). Summary upsert uses
// INSERT OR REPLACE keyed on (user_id, month, category_key). The DELETE
// runs against an explicit list of ids so it can't race a concurrent
// sync that just landed new rows for an old date.

function archiveCutoffMonth(now: Date = new Date()): string {
  // first day of the month TRANSACTION_HOT_WINDOW_MONTHS months ago
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() - TRANSACTION_HOT_WINDOW_MONTHS;
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 10); // YYYY-MM-01
}

interface ArchiveGroup {
  user_id: string;
  month:   string; // YYYY-MM
}

interface RawTxn {
  id:                string;
  user_id:           string;
  account_id:        string;
  category_id:       string | null;
  date:              string;
  amount_cents:      number;
  merchant_name:     string | null;
  category:          string | null;
  name:              string;
  pending:           number;
  notes:             string | null;
  plaid_transaction_id: string | null;
  is_manual:         number;
  created_at:        string;
}

async function archiveOldTransactions(env: DailyCronEnv): Promise<void> {
  const cutoffDate = archiveCutoffMonth(); // YYYY-MM-01

  let groupsProcessed = 0;
  let rowsArchived    = 0;

  try {
    // Find candidate (user_id, month) groups. Outer LIMIT bounds work;
    // the user_id-leading index makes this cheap even at scale.
    const { results: groups } = await env.DB_LEDGER
      .prepare(
        `SELECT user_id, substr(date, 1, 7) AS month
         FROM transactions
         WHERE date < ?
         GROUP BY user_id, substr(date, 1, 7)
         ORDER BY month ASC
         LIMIT ?`,
      )
      .bind(cutoffDate, TRANSACTION_ARCHIVE_MAX_GROUPS)
      .all<ArchiveGroup>();

    if (!groups || groups.length === 0) return;

    for (const g of groups) {
      try {
        const archived = await archiveOneUserMonth(env, g.user_id, g.month);
        rowsArchived += archived;
        groupsProcessed++;
      } catch (err) {
        // Log + skip this group — a partial failure shouldn't poison the
        // whole batch. The group will be retried on the next cron run.
        console.error(
          `[daily-cron] archive ${g.user_id}/${g.month} failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    // Visibility for backlog drift — if groupsRemaining stays > 0 for many
    // days in a row, raise TRANSACTION_ARCHIVE_MAX_GROUPS or move to a queue.
    const backlogRow = await env.DB_LEDGER
      .prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT 1 FROM transactions
           WHERE date < ?
           GROUP BY user_id, substr(date, 1, 7)
         )`,
      )
      .bind(cutoffDate)
      .first<{ n: number }>();
    const groupsRemaining = backlogRow?.n ?? 0;
    await env.KV_CACHE.put(
      "metrics:archiveBacklogGroups",
      JSON.stringify({ groupsRemaining, at: new Date().toISOString() }),
      { expirationTtl: 60 * 60 * 36 },
    ).catch(() => undefined);

    console.log(
      "[daily-cron] transactions archive:",
      `groups=${groupsProcessed}`,
      `rows=${rowsArchived}`,
      `backlog=${groupsRemaining}`,
      `cutoff=${cutoffDate}`,
    );
  } catch (err) {
    console.error(
      "[daily-cron] transactions archive failed:",
      err instanceof Error ? err.message : err,
    );
  }
}

async function archiveOneUserMonth(
  env: DailyCronEnv,
  userId: string,
  month: string,
): Promise<number> {
  const monthStart = `${month}-01`;
  // First day of the following month — used as the upper exclusive bound
  // so December rolls cleanly into January of the next year.
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);

  const { results: rows } = await env.DB_LEDGER
    .prepare(
      `SELECT id, user_id, account_id, category_id, date, amount_cents,
              merchant_name, category, name, pending, notes,
              plaid_transaction_id, is_manual, created_at
       FROM transactions
       WHERE user_id = ? AND date >= ? AND date < ?`,
    )
    .bind(userId, monthStart, next)
    .all<RawTxn>();

  if (!rows || rows.length === 0) return 0;

  // 1. Write to R2 as gzipped NDJSON. Key is deterministic — re-running
  //    overwrites cleanly, and a half-finished archive is recovered on the
  //    next tick. Both `.ndjson` (legacy uncompressed) and `.ndjson.gz`
  //    (current) are written to deterministic keys; the read-side fallback
  //    in lib/transactions/archive-fallback.ts probes for .gz first.
  const ndjson = rows.map((r) => JSON.stringify(r)).join("\n");
  const key = `archives/transactions/${userId}/${month}.ndjson.gz`;
  await putGzippedNdjson(env.R2, key, ndjson, {
    userId,
    month,
    rowCount: String(rows.length),
    archivedAt: new Date().toISOString(),
  });

  // 2. Compute per-category summary. Plaid sign convention: positive =
  //    outflow (spend), negative = inflow (income). income_cents is stored
  //    as the positive magnitude so report code doesn't have to flip signs.
  interface Bucket {
    txn_count:   number;
    total_cents: number;
    spend_cents: number;
    income_cents: number;
  }
  const buckets = new Map<string, Bucket>();
  for (const r of rows) {
    const key = r.category_id ?? "__uncat__";
    const b = buckets.get(key) ?? { txn_count: 0, total_cents: 0, spend_cents: 0, income_cents: 0 };
    b.txn_count   += 1;
    b.total_cents += r.amount_cents;
    if (r.amount_cents > 0) b.spend_cents  += r.amount_cents;
    else                    b.income_cents += -r.amount_cents;
    buckets.set(key, b);
  }

  // 3. Upsert summary rows. INSERT OR REPLACE because a re-run after
  //    partial failure must converge on the same final state.
  const summaryStmts = Array.from(buckets.entries()).map(([categoryKey, b]) =>
    env.DB_LEDGER
      .prepare(
        `INSERT OR REPLACE INTO transaction_monthly_summary
           (user_id, month, category_key, txn_count, total_cents, spend_cents, income_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(userId, month, categoryKey, b.txn_count, b.total_cents, b.spend_cents, b.income_cents),
  );
  if (summaryStmts.length > 0) {
    await env.DB_LEDGER.batch(summaryStmts);
  }

  // 4. Delete the raw rows. FTS5 triggers cascade the index automatically.
  await deleteByIdsChunked(env.DB_LEDGER, "transactions", rows.map((r) => r.id));

  return rows.length;
}

// ── Vectorize quota ─────────────────────────────────────────────────────────

async function checkVectorizeQuota(env: DailyCronEnv): Promise<void> {
  try {
    const stats = await env.VECTORIZE.describe();
    if (stats.vectorsCount > VECTORIZE_WARN) {
      await env.KV_CACHE.put(
        `alert:vectorize_quota:${new Date().toISOString().slice(0, 10)}`,
        JSON.stringify({ vectorsCount: stats.vectorsCount, threshold: VECTORIZE_WARN }),
        { expirationTtl: 60 * 60 * 24 * 7 },
      );
    }
  } catch (err) {
    console.error("[daily-cron] vectorize check failed:", err instanceof Error ? err.message : err);
  }
}
