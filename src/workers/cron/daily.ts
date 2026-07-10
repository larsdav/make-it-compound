/**
 * Daily cron — runs at 02:00 UTC, plus a 02:30 UTC cold-archive follow-up.
 *
 * 02:00 (`runDailyCron`) tasks (independent, no cold archivers — see below):
 *   1. D1 size monitoring — query the Cloudflare API for each DB's file_size,
 *      cache to KV so admin/metrics reads it, and alert when over the warn
 *      threshold.
 *   2. Retention sweeps, cost/heartbeat/integrity checks, notification fan-out.
 *   3. Vectorize quota check — alert at 90% of the 5M free-tier dimensions.
 *
 * 02:30 (`runDailyArchiveCron`, 2026-07-10 perf audit) — the four R2 cold
 * archivers (archiveOldTransactions, archiveOldAuditLogs,
 * archiveCancelledCoachSessionNotes, archiveOldCoachAccessLog). Each does its
 * own bounded multi-page D1+R2 sweep; bundled into the SAME ~1,000-subrequest
 * 02:00 invocation alongside ~16 unrelated tasks, the archivers alone could
 * exceed the consumer worker's per-invocation subrequest ceiling (see each
 * function's cap for the math). Splitting them into their own slot 30 minutes
 * later gives them a dedicated budget. All four are age-based + idempotent
 * (dedup on id / deterministic R2 key / ON CONFLICT) — nothing here assumes
 * same-invocation ordering with the 02:00 tasks, so the 30-minute gap changes
 * nothing about correctness, only CPU/subrequest isolation.
 *
 * Triggered by the consumer worker's `scheduled` handler. Receives the same
 * `env` shape the queue consumers do.
 */

import type {
  AnalyticsEngineDataset,
  D1Database,
  KVNamespace,
  R2Bucket,
  VectorizeIndex,
} from "@cloudflare/workers-types";
import { emitBudgetMethodAnalytics } from "./budget-method-events";
import { sendOnboardingAbandonedNudges } from "./onboarding-nudge";
import { checkCostThresholds } from "./cost-alerts";
import { checkCronHeartbeats } from "./heartbeat";
import { sendAdminAlert } from "./alert-email";
import { sendFanoutBatch } from "./fanout-producer";
import { checkAuditChainIntegrity } from "./audit-integrity";
import { runEnrichDrainCron } from "./enrich-drain";
import type { AuditAction } from "@/lib/audit";
import { allLedgerShards, ledgerForUser } from "@/lib/db/ledger";
import { runFundMetricsDrainCron } from "./fund-metrics-drain";
import { runVectorizeBackfillCron } from "./vectorize-backfill";
import { withTimeout } from "@/lib/resilience";
import { requirePrivateR2, r2GetPrivate } from "@/lib/r2-private";
import { purgeExpiredDataExports } from "@/lib/lifecycle/export-purge";
import { sha256Hex } from "@/lib/crypto";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.daily" });

interface DailyCronEnv {
  DB_CORE: D1Database;
  DB_NOTIFS: D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT: D1Database;
  DB_SESSIONS: D1Database;
  DB_CACHE: D1Database;
  KV_CACHE: KVNamespace;
  /** PUBLIC bucket (compound-files, served at assets.makeitcompound.com) —
   *  legacy read-fallback only; no archive may be written here (LIFE-1). */
  R2: R2Bucket;
  /** PRIVATE bucket (compound-private) — every cold archive this cron writes
   *  (transactions, webhooks, email-events, coach-access, session-notes).
   *  Writes go through requirePrivateR2, which throws when unbound. */
  R2_PRIVATE?: R2Bucket;
  /** Transaction-embedding index — the archive sweep purges an archived row's
   *  vector in the same pass that deletes the row (2026-07-01 follow-up:
   *  without this, archived-transaction vectors accrued outside every purge
   *  path — account deletion's id scan only sees LIVE ledger rows). Optional:
   *  purge is best-effort and skipped when unbound. */
  VECTORIZE?: VectorizeIndex;
  // Dedicated object-locked (indefinite-retention) bucket for the immutable
  // audit-log artifacts (chain-head anchors + the audit_log cold archive).
  // Optional: falls back to the private bucket until the binding is deployed
  // (see wrangler.consumer.jsonc). NOT used for webhook/email-event archives —
  // those keep a finite retention that an indefinite lock would wrongly make
  // permanent.
  R2_AUDIT?: R2Bucket;
  // Analytics Engine — time-derived budget-method events (onboarding/
  // migration abandonment, expired household invites). Optional: emitters
  // no-op without the binding.
  ANALYTICS?: AnalyticsEngineDataset;
  // Per-user fan-out queue. Bill reminders, transfer pairing, and coach
  // activation reminders all enqueue one message per affected user and
  // are processed by handleFanoutBatch in the consumer worker.
  FANOUT_QUEUE: import("@cloudflare/workers-types").Queue<unknown>;
  // Email queue — the household-invite expiry reminder enqueues one message
  // per pending invite; rendered + sent by sendQueuedEmail in this worker.
  EMAIL_QUEUE: import("@cloudflare/workers-types").Queue<unknown>;
  // Account-scoped CF API token (D1:Read). Optional — size check is skipped
  // if not configured.
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  // Database IDs for the size API call.
  DB_CORE_ID: string;
  DB_LEDGER_ID: string;
  DB_AUDIT_ID: string;
  DB_SESSIONS_ID: string;
  DB_NOTIFS_ID: string;
  DB_CACHE_ID: string;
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
// without blowing the worker CPU budget. 200 → 100 (2026-07-10 perf audit):
// each group costs ~6-7 subrequests (live-row SELECT, R2 archive read(s),
// R2 write, batched summary upsert, chunked Vectorize purge, chunked D1
// delete), so 200 groups alone could reach ~1,200-1,400 — already over the
// consumer worker's ~1,000-subrequest invocation ceiling before counting the
// other three archivers it now runs alongside in runDailyArchiveCron (02:30).
const TRANSACTION_ARCHIVE_MAX_GROUPS = 100;

export async function runDailyCron(env: DailyCronEnv): Promise<void> {
  // Stamp a run id into audit_log so we can prove the cron actually fired,
  // distinguish runs in postmortems, and tie sub-task outcomes together.
  // Writes go straight to DB_AUDIT — the consumer worker doesn't run inside
  // a Next.js context, so writeAuditLog()'s getEnvAsync() path isn't safe.
  const runId    = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  await writeCronAudit(env, runId, "cron.daily.started", { cron: "daily", startedAt }).catch(
    (err) => log.error("audit_start_failed", { runId, err }),
  );

  // checkD1Sizes runs first because checkCostThresholds reads its KV output
  // (`metrics:dbSizeBytes`) to decide whether to fire the D1 size alert.
  await checkD1Sizes(env);
  const results = await Promise.allSettled([
    // The four R2 cold archivers (archiveOldTransactions, archiveOldAuditLogs,
    // archiveCancelledCoachSessionNotes, archiveOldCoachAccessLog) moved to
    // their own 02:30 invocation (runDailyArchiveCron, below) — bundled here
    // with the ~16 tasks below they could exceed the per-invocation
    // subrequest budget on their own (2026-07-10 perf audit).
    cleanupNotifications(env),
    cleanupLogs(env),
    // GDPR export R2 object + data_exports row purge (>30 days from
    // completion, or request time if never completed) — the download route
    // only 410s the LINK at 7 days; nothing removed the object/row until now.
    purgeExpiredDataExports(env),
    checkCostThresholds(env),
    checkCronHeartbeats(env),
    checkAuditChainIntegrity(env),
    notifyUpcomingBills(env),
    notifyCoachesWithoutSubscription(env),
    notifyStaleCoachApplications(env),
    retryTransferPairing(env),
    runEnrichDrainCron(env as unknown as import("@/lib/db/env").CompoundEnv),
    refreshD1QueryPlanner(env),
    runFundMetricsDrainCron(env as unknown as import("@/lib/db/env").CompoundEnv),
    // One-time method-metadata backfill for transaction embeddings (Gap 9).
    // No-ops once the completion flag is set; ≤500 transactions per night.
    runVectorizeBackfillCron(env as unknown as import("@/lib/db/env").CompoundEnv),
    // Time-derived analytics events (Gap 4): onboarding.abandoned,
    // household.invite_expired, migration.abandoned — sliding one-day
    // windows so each row fires exactly once.
    emitBudgetMethodAnalytics(env),
    // 48h-before-expiry reminder to pending household invitees (growth WS-7).
    remindExpiringHouseholdInvites(env),
    // "Finish your setup" email for onboarding abandoned 24–48h ago (WS-5).
    sendOnboardingAbandonedNudges(env),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled").length;
  const rejected  = results.length - fulfilled;
  const finishedAt = new Date().toISOString();
  const action: AuditAction = rejected > 0 ? "cron.daily.failed" : "cron.daily.completed";
  await writeCronAudit(env, runId, action, {
    cron: "daily",
    startedAt,
    finishedAt,
    durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
    tasksFulfilled: fulfilled,
    tasksRejected:  rejected,
  }).catch((err) => log.error("audit_end_failed", { runId, err }));
}

/**
 * 02:30 UTC — cold-archive sweep (2026-07-10 perf audit). Split out of
 * runDailyCron: see the file header for why. Shares writeCronAudit's
 * "cron.daily.*" AuditAction trio with the 02:00 run (no separate literal
 * exists) — `metadata.cron` discriminates which invocation a row belongs to.
 */
export async function runDailyArchiveCron(env: DailyCronEnv): Promise<void> {
  const runId    = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  await writeCronAudit(env, runId, "cron.daily.started", { cron: "daily_archive", startedAt }).catch(
    (err) => log.error("audit_start_failed", { runId, err }),
  );

  // Sequential + cap-gated, NOT Promise.allSettled — all four archivers share
  // this invocation's ~1,000-subrequest budget, and their individual caps
  // (≈700/600/300/300 worst case) can sum past it on an everything-backlogged
  // night. Each archiver returns true when it exhausted its own cap (a
  // big-backlog signal); the run stops there so the invocation stays inside
  // one archiver's worst case, and the rest run first thing tomorrow night —
  // all four are age-based, idempotent, and resume where they left off. This
  // bounds the common catch-up case; a night where several archivers each sit
  // JUST under their caps can still stack, but that needs a knife-edge
  // backlog in multiple tables at once and the failure mode is a logged
  // partial run, not lost work.
  const archivers: ReadonlyArray<
    readonly [string, (env: DailyCronEnv) => Promise<boolean>]
  > = [
    ["transactions",        archiveOldTransactions],
    ["audit_logs",          archiveOldAuditLogs],
    ["coach_session_notes", archiveCancelledCoachSessionNotes],
    ["coach_access_log",    archiveOldCoachAccessLog],
  ];

  let fulfilled = 0;
  let rejected  = 0;
  let stoppedAfter: string | null = null;
  for (const [name, archiver] of archivers) {
    try {
      const cappedOut = await archiver(env);
      fulfilled++;
      if (cappedOut) {
        stoppedAfter = name;
        log.warn("daily_archive_stopped_early", { after: name });
        break;
      }
    } catch (err) {
      rejected++;
      log.error("daily_archive_task_failed", { task: name, err });
    }
  }

  const finishedAt = new Date().toISOString();
  const action: AuditAction = rejected > 0 ? "cron.daily.failed" : "cron.daily.completed";
  await writeCronAudit(env, runId, action, {
    cron: "daily_archive",
    startedAt,
    finishedAt,
    durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
    tasksFulfilled: fulfilled,
    tasksRejected:  rejected,
    ...(stoppedAfter ? { stoppedAfter } : {}),
  }).catch((err) => log.error("audit_end_failed", { runId, err }));
}

/**
 * Write a single audit_log row from the consumer-worker cron context.
 * Bypasses lib/audit.ts because that module relies on the Next.js
 * Cloudflare-context accessor, which isn't available here, and instead uses
 * the Next-free hash-chain writer in lib/audit-core. Cron rows therefore
 * carry prev_hash / row_hash like every other audit row and participate in
 * the tamper-evident chain (verifyAuditChain) rather than being skipped.
 */
async function writeCronAudit(
  env:      DailyCronEnv,
  runId:    string,
  action:   AuditAction,
  metadata: Record<string, unknown>,
): Promise<void> {
  const { insertAuditRowWithEnv } = await import("@/lib/audit-core");
  await insertAuditRowWithEnv(env.DB_AUDIT, {
    userId:       null,
    action,
    resourceType: "cron_run",
    resourceId:   runId,
    success:      action !== "cron.daily.failed",
    metadata,
  });
}

// ── D1 ANALYZE (query-planner refresh) ─────────────────────────────────────
//
// SQLite's planner relies on sqlite_stat1 to pick efficient index paths.
// On D1 those stats go stale as tables grow + archive — without periodic
// ANALYZE, the planner can fall back to full scans on indexed columns.
//
// Cost discipline: a plain `ANALYZE;` re-samples EVERY index on EVERY table of
// a DB, and D1 won't authorize `PRAGMA analysis_limit` (SQLITE_AUTH) to cap the
// sampling. On the unbounded `transactions` (ledger) + `audit_log` (audit)
// tables that's a large recurring rows-read charge and risks the cron CPU cap.
// So we:
//   • TARGET specific planner-critical tables instead of whole-DB ANALYZE;
//   • run the small/bounded ones WEEKLY (core, webhook_events);
//   • run the unbounded giants (transactions, audit_log) MONTHLY — their
//     distribution shifts slowly, so weekly re-sampling bought little;
//   • SKIP cache/sessions/notifs entirely — high-churn, planner-insensitive,
//     and their stats don't drive expensive query paths.
// Best-effort per target (failures are logged, not fatal).

async function refreshD1QueryPlanner(env: DailyCronEnv): Promise<void> {
  const today = new Date();
  if (today.getUTCDay() !== 0) return;                 // Sundays only
  const firstSundayOfMonth = today.getUTCDate() <= 7;  // monthly cadence anchor

  const ledgerShards = allLedgerShards(env);

  // (db label, statement) pairs. `ANALYZE <table>` re-samples just that table's
  // indexes — far cheaper than a whole-DB ANALYZE when one table dwarfs the rest.
  const targets: Array<{ name: string; db: D1Database; sql: string; monthly?: boolean }> = [
    // Core is schema-heavy but each table is bounded — a full ANALYZE is cheap
    // and keeps every planner path fresh. Weekly.
    { name: "core",                 db: env.DB_CORE,  sql: "ANALYZE;" },
    // Audit: webhook_events is bounded (churns, retention-pruned) → weekly;
    // audit_log is append-only + unbounded → monthly.
    { name: "audit:webhook_events", db: env.DB_AUDIT, sql: "ANALYZE webhook_events;" },
    { name: "audit:audit_log",      db: env.DB_AUDIT, sql: "ANALYZE audit_log;", monthly: true },
    // Ledger: the `transactions` table is the unbounded grower → monthly.
    ...ledgerShards.map((db, i) => ({
      name: ledgerShards.length === 1 ? "ledger:transactions" : `ledger-${i}:transactions`,
      db,
      sql: "ANALYZE transactions;",
      monthly: true,
    })),
  ];

  for (const { name, db, sql, monthly } of targets) {
    if (monthly && !firstSundayOfMonth) continue;
    try {
      await db.exec(sql);
      log.info("analyze_ok", { db: name });
    } catch (err) {
      log.error("analyze_failed", { db: name, err });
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
    // Cross-user scan — each ledger shard (one today) holds a disjoint set of
    // users, so a per-shard GROUP BY user_id is complete; concatenate results.
    const results: Array<{ user_id: string }> = [];
    for (const ledger of allLedgerShards(env)) {
      const { results: shardRows } = await ledger
        .prepare(
          `SELECT user_id FROM transactions
           WHERE date >= ?
           GROUP BY user_id
           HAVING COUNT(*) >= 2
           LIMIT 20000`,
        )
        .bind(since)
        .all<{ user_id: string }>();
      if (shardRows?.length) results.push(...shardRows);
    }
    if (!results.length) return;

    const runDate = new Date().toISOString();
    await sendFanoutBatch(env.FANOUT_QUEUE, results.map((r) => ({
      kind: "transfer_pairing" as const,
      userId: r.user_id,
      runDate,
    })));
    log.info("transfer_pairing_enqueued", { users: results.length });
  } catch (err) {
    log.error("transfer_pairing_failed", { err });
  }
}

// ── Coach activation reminder ───────────────────────────────────────────────
//
// The coach trial runs through Paddle (started at first checkout). Seven days
// before a trialing coach's trial expires, send a single email reminding them
// their card is about to be charged. Also catches approved coaches who never
// picked a plan and have no subscription row at all (approved 7+ days ago).
// Dedup via KV — one reminder per coach, ever, no follow-ups.

async function notifyCoachesWithoutSubscription(env: DailyCronEnv): Promise<void> {
  try {
    const now = new Date().toISOString();
    // Trial expiring within 7 days and not yet on a paid plan.
    const warningWindowEnd = new Date(Date.now() + 7 * 86_400_000).toISOString();
    // Fallback: coaches approved 7+ days ago who somehow have no subscription row.
    const legacyCutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT cp.id AS coach_id
           FROM coach_profiles cp
          WHERE cp.application_status = 'approved'
            AND (
              -- Trial expiring within 7 days with no paid subscription yet
              EXISTS (
                SELECT 1 FROM coach_subscriptions cs
                 WHERE cs.coach_id = cp.id
                   AND cs.status = 'trialing'
                   AND cs.trial_ends_at IS NOT NULL
                   AND cs.trial_ends_at <= ?
                   AND cs.trial_ends_at > ?
                   AND cs.billing_subscription_ref IS NULL
              )
              OR
              -- Coaches who never picked a plan: approved 7+ days ago, no sub row
              (
                cp.approved_at IS NOT NULL
                AND cp.approved_at <= ?
                AND NOT EXISTS (
                  SELECT 1 FROM coach_subscriptions cs2
                   WHERE cs2.coach_id = cp.id
                     AND cs2.status IN ('active','trialing','past_due')
                )
              )
            )
          LIMIT 2000`,
      )
      .bind(warningWindowEnd, now, legacyCutoff)
      .all<{ coach_id: string }>();

    if (!results?.length) return;

    // No producer-side KV dedup pre-filter (removed 2026-07-10 perf audit —
    // it cost up to `results.length` KV.get subrequests here for zero
    // behavior change): runCoachActivationReminder in fanout.ts already
    // checks the SAME `coach:activation_reminder:<coachId>` marker under its
    // own KV write before sending, so an already-notified coach's message is
    // a cheap per-message no-op in the consumer instead of a producer-side
    // read burning this invocation's budget.
    const runDate = new Date().toISOString();
    await sendFanoutBatch(env.FANOUT_QUEUE, results.map((row) => ({
      kind:    "coach_activation_reminder" as const,
      coachId: row.coach_id,
      runDate,
    })));
    log.info("coach_activation_enqueued", { coaches: results.length });
  } catch (err) {
    log.error("coach_activation_failed", { err });
  }
}

// ── Stale coach-application escalation ──────────────────────────────────────
//
// The apply form + received email promise a review "within 2 business days".
// This task backstops that SLA: any application still pending 36+ hours after
// submission triggers one admin escalation email (aggregate, with a link to
// the review queue). Dedup via KV — one escalation per application, ever;
// 36h rather than 48h so the admin still has a working day of headroom
// before the promise is broken.

const APPLICATION_SLA_ESCALATION_HOURS = 36;

async function notifyStaleCoachApplications(env: DailyCronEnv): Promise<void> {
  try {
    const cutoff = new Date(
      Date.now() - APPLICATION_SLA_ESCALATION_HOURS * 3_600_000,
    ).toISOString();
    // Uses idx_coach_profiles_pending_submitted (partial index on pending).
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id, display_name, submitted_at
           FROM coach_profiles
          WHERE application_status = 'pending'
            AND submitted_at IS NOT NULL
            AND submitted_at <= ?
          ORDER BY submitted_at ASC
          LIMIT 200`,
      )
      .bind(cutoff)
      .all<{ id: string; display_name: string; submitted_at: string }>();

    if (!results?.length) return;

    const stale: typeof results = [];
    for (const row of results) {
      const already = await env.KV_CACHE.get(`coach:application_sla_escalation:${row.id}`);
      if (!already) stale.push(row);
    }
    if (stale.length === 0) return;

    const rows = stale
      .map((r) => {
        const hours = Math.round((Date.now() - Date.parse(r.submitted_at)) / 3_600_000);
        return `<li style="margin:0 0 6px">${r.display_name} — pending ${hours}h (submitted ${r.submitted_at.slice(0, 10)})</li>`;
      })
      .join("");
    await sendAdminAlert(
      env,
      "coach-applications",
      `${stale.length} coach application${stale.length === 1 ? "" : "s"} pending past the review SLA`,
      `<p>The apply flow promises a decision within 2 business days. These applications have been pending ${APPLICATION_SLA_ESCALATION_HOURS}+ hours:</p>
       <ul style="padding-left:18px">${rows}</ul>
       <p><a href="https://makeitcompound.com/admin/coaches/applications">Review the queue →</a></p>`,
      "Sent by the daily cron. Dedup: one escalation per application, ever.",
    );

    // Mark AFTER the send so a Resend failure retries tomorrow.
    for (const row of stale) {
      await env.KV_CACHE.put(
        `coach:application_sla_escalation:${row.id}`,
        new Date().toISOString(),
        { expirationTtl: 90 * 86_400 },
      );
    }
    log.info("coach_application_sla_escalated", { applications: stale.length });
  } catch (err) {
    log.error("coach_application_sla_failed", { err });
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
    // Cross-user scan — disjoint users per shard (one today), so per-shard
    // GROUP BY is complete; concatenate.
    const activeUsers: Array<{ user_id: string }> = [];
    for (const ledger of allLedgerShards(env)) {
      const { results: shardRows } = await ledger
        .prepare(
          `SELECT user_id FROM transactions
           WHERE date >= ?
           GROUP BY user_id
           HAVING COUNT(*) >= 5
           LIMIT 20000`,
        )
        .bind(thirtyDaysAgo)
        .all<{ user_id: string }>();
      if (shardRows?.length) activeUsers.push(...shardRows);
    }

    if (activeUsers.length === 0) return;

    const runDate = new Date().toISOString();
    await sendFanoutBatch(env.FANOUT_QUEUE, activeUsers.map((u) => ({
      kind: "bill_reminders" as const,
      userId: u.user_id,
      runDate,
    })));
    log.info("bill_reminders_enqueued", { users: activeUsers.length });
  } catch (err) {
    log.error("notify_upcoming_bills_failed", { err });
  }
}

// ── Household-invite expiry reminder (growth plan WS-7) ─────────────────────
//
// Pending invitations expire 7 days after send (lib/household.ts). Invites
// entering their last 48h get ONE reminder email to the invitee. The DB
// stores only the token's sha256 hash, so the original link can't be
// re-rendered — instead the reminder ROTATES the token (same strength, same
// expiry) and carries the fresh link; the copy says it replaces the earlier
// one. Ordering is deliberate: enqueue FIRST, then rotate+stamp — if the
// enqueue fails nothing is stamped and tomorrow retries; if the rotate fails
// after a successful enqueue the reminder's link is dead but the ORIGINAL
// still works and tomorrow re-sends (worst case a duplicate email, never a
// dead end). `reminder_sent_at` (migration 0118) is the one-shot dedup.

const INVITE_REMINDER_WINDOW_H = 48;

async function remindExpiringHouseholdInvites(env: DailyCronEnv): Promise<void> {
  const now = new Date();
  const windowEnd = new Date(now.getTime() + INVITE_REMINDER_WINDOW_H * 3_600_000);

  let rows: Array<{
    id: string;
    invited_email: string;
    invited_by: string;
    expires_at: string;
    owner_name: string | null;
    owner_email: string | null;
  }>;
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT hi.id, hi.invited_email, hi.invited_by, hi.expires_at,
                p.full_name AS owner_name, p.email AS owner_email
         FROM household_invitations hi
         JOIN profiles p ON p.id = hi.invited_by
         WHERE hi.accepted_at IS NULL
           AND hi.reminder_sent_at IS NULL
           AND hi.expires_at > ?
           AND hi.expires_at <= ?
         LIMIT 200`,
      )
      .bind(now.toISOString(), windowEnd.toISOString())
      .all<{
        id: string;
        invited_email: string;
        invited_by: string;
        expires_at: string;
        owner_name: string | null;
        owner_email: string | null;
      }>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("invite_reminder_scan_failed", { err });
    return;
  }

  let sent = 0;
  for (const row of rows) {
    try {
      const rawToken = crypto.randomUUID().replace(/-/g, "");
      const tokenHash = await sha256Hex(rawToken);
      const ownerLabel = (row.owner_name || row.owner_email || "Your partner").trim();

      await env.EMAIL_QUEUE.send({
        type:      "household_invite_reminder",
        email:     row.invited_email,
        ownerName: ownerLabel,
        token:     rawToken,
        expiresAt: row.expires_at,
      });

      await env.DB_CORE
        .prepare(
          `UPDATE household_invitations
           SET token = ?, reminder_sent_at = ?
           WHERE id = ? AND accepted_at IS NULL`,
        )
        .bind(tokenHash, now.toISOString(), row.id)
        .run();

      trackEvent(env, "household.invite_reminder_sent", { owner_id: row.invited_by });
      sent++;
    } catch (err) {
      log.error("invite_reminder_failed", { inviteId: row.id, err });
    }
  }
  if (sent > 0) log.info("invite_reminders_sent", { count: sent });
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

    log.info("notifications_cleanup", {
      dismissedPurged: dismissed.meta?.changes ?? 0,
      stalePurged: stale.meta?.changes ?? 0,
    });
  } catch (err) {
    log.error("notifications_cleanup_failed", { err });
  }
}

// ── Append-only log retention ────────────────────────────────────────────────
//
// Several user-keyed log/audit tables accreted with NO pruning path, growing
// unbounded toward the documented 10 GB D1 cap (specs/database-and-migrations.md).
// Each is a simple bounded DELETE on its timestamp column. Retention windows are
// generous — these are operational/dedup history, never the user's primary data:
//   • notification_log   (core, sent_at)   — email-send dedup; the dedup window is
//     never longer than a few weeks, so 365d is ample for ops debugging.
//   • weekly_wins        (core, created_at) — surfaced win history; 2 years.
//   • budget_health_scores (core, created_at) — weekly score history; 2 years.
//   • merchant_intelligence_audit + fund_metrics_audit (cache, called_at) —
//     enrichment call logs whose schema comments PROMISED "30-day retention via
//     daily cron" but the deletion code was never written until now.
//   • active_sessions (core, last_active_at) — migration 0008's comment
//     promised a "sweep stale rows (last_active_at older than 90 days) —
//     nightly cron" that was never built (2026-07-10 perf audit). Rows still
//     being refreshed carry a recent last_active_at, so live sessions are
//     naturally spared by the same column the sweep prunes on.
//   • ops_counters (core, updated_at) — migration 0134's D1-backed atomic
//     counters (email_cf_sent/email_cf_failed, ai:calls); its own comment
//     documents this exact 60-day sweep.
const LOG_RETENTION: ReadonlyArray<{
  binding: "DB_CORE" | "DB_AUDIT" | "DB_CACHE";
  table:   string;
  column:  string;
  days:    number;
}> = [
  { binding: "DB_CORE",  table: "notification_log",          column: "sent_at",    days: 365 },
  { binding: "DB_CORE",  table: "weekly_wins",               column: "created_at", days: 730 },
  { binding: "DB_CORE",  table: "budget_health_scores",      column: "created_at", days: 730 },
  // Day-level activity ledger (migration 0128) — retention analytics only
  // need the same 2-year window as the score/wins history it joins against.
  { binding: "DB_CORE",  table: "user_activity_days",        column: "first_seen_at", days: 730 },
  { binding: "DB_CORE",  table: "active_sessions",           column: "last_active_at", days: 90 },
  { binding: "DB_CORE",  table: "ops_counters",              column: "updated_at", days: 60 },
  { binding: "DB_CACHE", table: "merchant_intelligence_audit", column: "called_at", days: 30 },
  { binding: "DB_CACHE", table: "fund_metrics_audit",        column: "called_at", days: 30 },
];

export async function cleanupLogs(env: DailyCronEnv): Promise<void> {
  for (const { binding, table, column, days } of LOG_RETENTION) {
    try {
      const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
      // Table + column come from the const allow-list above (never request
      // input) — safe to interpolate. The cutoff is bound.
      const res = await env[binding]
        .prepare(`DELETE FROM ${table} WHERE ${column} < ?`)
        .bind(cutoff)
        .run();
      const purged = res.meta?.changes ?? 0;
      if (purged > 0) log.info("log_retention_purged", { table, purged, days });
    } catch (err) {
      log.error("log_retention_failed", { table, err });
    }
  }
}

// ── D1 size monitor ─────────────────────────────────────────────────────────

interface SizedDb {
  binding: keyof Pick<DailyCronEnv, "DB_CORE" | "DB_LEDGER" | "DB_AUDIT" | "DB_SESSIONS" | "DB_NOTIFS" | "DB_CACHE">;
  name: string;
  id: string;
}

async function checkD1Sizes(env: DailyCronEnv): Promise<void> {
  if (!env.CLOUDFLARE_API_TOKEN) return; // optional — skip silently

  // NOTE: size monitoring keys off CF database IDs, not D1 handles, so it
  // can't go through allLedgerShards() (which returns handles only). When the
  // ledger shards, add each shard's *_ID here so every shard is size-checked —
  // otherwise a new shard would grow unmonitored toward the 10 GB cap.
  const dbs: SizedDb[] = [
    { binding: "DB_CORE",     name: "compound-core",     id: env.DB_CORE_ID },
    { binding: "DB_LEDGER",   name: "compound-ledger",   id: env.DB_LEDGER_ID },
    { binding: "DB_AUDIT",    name: "compound-audit",    id: env.DB_AUDIT_ID },
    { binding: "DB_SESSIONS", name: "compound-sessions", id: env.DB_SESSIONS_ID },
    // compound-notifs + compound-cache were omitted at split time — both grow
    // (in-app notifications; merchant_intelligence + the *_audit log tables) and
    // were invisible to the 10 GB-cap warning until now (id vars added alongside).
    { binding: "DB_NOTIFS",   name: "compound-notifs",   id: env.DB_NOTIFS_ID },
    { binding: "DB_CACHE",    name: "compound-cache",    id: env.DB_CACHE_ID },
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
      log.error("d1_size_check_failed", { db: db.name, err });
    }
  }

  // Cache the aggregate so the admin overview can render without paying for
  // a CF API round-trip on every page render.
  await env.KV_CACHE.put(
    "metrics:dbSizeBytes",
    JSON.stringify({ bytes: totalBytes, at: new Date().toISOString() }),
    { expirationTtl: 60 * 60 * 36 }, // 36h cushion — survives a missed cron
  ).catch((err) => log.warn("kv_put_db_size_failed", { err }));
}

/** Ceiling per CF-API size lookup — checkD1Sizes runs these SERIALLY before
 *  the rest of the daily batch, so a single hung request without this could
 *  stall the whole 02:00 cron. A timeout rejects into the per-DB try/catch in
 *  checkD1Sizes (same `d1_size_check_failed` handling as any other failure). */
const CF_API_TIMEOUT_MS = 10_000;

async function fetchD1Size(env: DailyCronEnv, databaseId: string): Promise<number> {
  const res = await withTimeout(
    () =>
      fetch(
        `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${databaseId}`,
        { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN!}` } },
      ),
    CF_API_TIMEOUT_MS,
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

// Shared per-run iteration budget across the THREE sequential loops below
// (audit_log, webhook_events, email_events) — 2026-07-10 perf audit. Each
// iteration costs ≈15 subrequests worst case (a 1000-row SELECT + one R2
// gzip PUT + up to 13 chunked DELETEs at D1_DELETE_CHUNK=80), so the old
// independent per-loop caps (50+20+20=90) could reach ~1,350 subrequests on
// their own — over the consumer worker's ~1,000/invocation ceiling even
// after this function moved into its own 02:30 slot (runDailyArchiveCron),
// since it now runs alongside three sibling archivers. A shared budget of 40
// bounds this function's worst case to ≤40×15=600. A backlog beyond the
// budget drains over subsequent nights (age-based + idempotent); truncation
// is logged so a persistent backlog is visible.
const ARCHIVE_AUDIT_LOG_ITERATION_BUDGET = 40;

async function archiveOldAuditLogs(env: DailyCronEnv): Promise<boolean> {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - AUDIT_RETENTION_DAYS);
  const cutoffISO = cutoff.toISOString();

  let iterationsUsed = 0;
  let truncated = false;

  // Loop in batches of 1000 — D1 quotas favour many small statements.
  // Each iteration is wrapped in try/catch so a transient R2 failure on
  // one batch doesn't abort the entire daily cron task (the catch in the
  // parent `runDailyCron` would let other tasks continue, but until this
  // function returned we'd lose observability of which batch failed).
  for (let i = 0; i < 50; i++) {
    if (iterationsUsed >= ARCHIVE_AUDIT_LOG_ITERATION_BUDGET) { truncated = true; break; }
    iterationsUsed++;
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
      // The audit_log cold archive is the durable record beyond the 90-day hot
      // window, so it goes to the immutable, object-locked bucket when bound
      // (falls back to the general bucket until the binding is deployed). Keys
      // are timestamp-unique, so write-once object lock never blocks a re-run.
      await putGzippedNdjson(env.R2_AUDIT ?? requirePrivateR2(env), key, ndjson);

      await deleteByIdsChunked(env.DB_AUDIT, "audit_log", results.map((r) => r.id as string));

      if (results.length < 1000) break;
    } catch (err) {
      log.error("archive_audit_batch_failed", { batch: i, err });
      // Bail to avoid an infinite retry loop on the same poison batch; the
      // next cron tick re-tries from scratch with whatever rows remain.
      break;
    }
  }

  // Archive only PROCESSED webhook_events older than the cutoff. Failed,
  // dead-lettered, and stuck-in-received events are NEVER deleted — they're
  // flagged for ops review below so we never silently lose a broken signal.
  for (let i = 0; i < 20; i++) {
    if (iterationsUsed >= ARCHIVE_AUDIT_LOG_ITERATION_BUDGET) { truncated = true; break; }
    iterationsUsed++;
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
    await putGzippedNdjson(requirePrivateR2(env), key, ndjson);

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
    log.info("webhook_events_flagged", { count: flagged.meta?.changes });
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
    if (iterationsUsed >= ARCHIVE_AUDIT_LOG_ITERATION_BUDGET) { truncated = true; break; }
    iterationsUsed++;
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
    await putGzippedNdjson(requirePrivateR2(env), key, ndjson);

    await deleteByIdsChunked(env.DB_AUDIT, "email_events", results.map((r) => r.id as string));

    if (results.length < 1000) break;
  }

  if (truncated) {
    log.warn("archive_old_audit_logs_iteration_budget_reached", {
      iterationsUsed,
      budget: ARCHIVE_AUDIT_LOG_ITERATION_BUDGET,
    });
  }
  return truncated;
}

// ── coach_access_log archive (>90 days → R2) ───────────────────────────────
//
// Coach read events are append-only and grow linearly with engagement
// (~5 reads/client/day at scale). The dashboard only ever shows recent
// activity, so anything older than the audit retention window moves to
// R2 alongside the audit_log archive. Schema is in compound-core, not
// compound-audit — keep the archive prefix distinct so consumers can tell
// the two apart.

async function archiveOldCoachAccessLog(env: DailyCronEnv): Promise<boolean> {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - AUDIT_RETENTION_DAYS);
  const cutoffISO = cutoff.toISOString();

  let sawEndOfBacklog = false;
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
    if (!results || results.length === 0) { sawEndOfBacklog = true; break; }

    const ndjson = results.map((r) => JSON.stringify(r)).join("\n");
    const now = new Date();
    const key = `archives/coach-access/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/coach-access-${Date.now()}-${i}.ndjson.gz`;
    await putGzippedNdjson(requirePrivateR2(env), key, ndjson);

    await deleteByIdsChunked(env.DB_CORE, "coach_access_log", results.map((r) => r.id as string));

    if (results.length < 1000) { sawEndOfBacklog = true; break; }
  }
  return !sawEndOfBacklog;
}

// ── Session notes of cancelled coaches (90 days post-cancel → R2) ──────────
//
// When a coach's subscription ends, their session notes are retained in
// compound-sessions for 90 days (a resubscribing coach inside that window
// picks up where they left off), then archived to R2 and deleted from D1.
// The rows are archived AS STORED — `note` is AES-256-GCM ciphertext, so the
// archive is unreadable without DATA_ENCRYPTION_KEY (same posture as D1).
// Coaches with a currently active/trialing subscription are never touched;
// a coach who resubscribes after 90 days starts with an empty notes panel
// (the archive is retrievable manually from R2 if ever needed).

// GLOBAL cap on note-batches PER RUN, shared across every coach in the
// candidate set — 2026-07-10 perf audit. The old bound was PER-COACH
// (≤20 batches × up to 200 coaches = ≤4,000 batches/run, each ≈15
// subrequests worst case — a multiplicative blow-up with no overall ceiling).
// 20 batches/run × ≈15 subrequests ≈ 300, comfortably inside this function's
// share of the 02:30 archive invocation's budget. A coach with a large
// backlog drains over multiple nights (age-based + idempotent); truncation
// is logged so a persistent backlog is visible.
const SESSION_NOTES_ARCHIVE_BATCH_BUDGET = 20;

async function archiveCancelledCoachSessionNotes(env: DailyCronEnv): Promise<boolean> {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - AUDIT_RETENTION_DAYS);
  const cutoffISO = cutoff.toISOString();

  try {
    // Coaches cancelled 90+ days ago who still have notes in D1.
    const { results: coaches } = await env.DB_CORE
      .prepare(
        `SELECT coach_id FROM coach_subscriptions
         WHERE status = 'cancelled'
           AND cancelled_at IS NOT NULL
           AND cancelled_at < ?
         LIMIT 200`,
      )
      .bind(cutoffISO)
      .all<{ coach_id: string }>();
    if (!coaches?.length) return false;

    let archivedTotal = 0;
    let batchesUsed   = 0;
    for (const { coach_id } of coaches) {
      if (batchesUsed >= SESSION_NOTES_ARCHIVE_BATCH_BUDGET) break;
      for (let i = 0; i < 20; i++) {
        if (batchesUsed >= SESSION_NOTES_ARCHIVE_BATCH_BUDGET) break;
        batchesUsed++;
        const { results } = await env.DB_SESSIONS
          .prepare(
            `SELECT id, coach_id, client_id, note, session_date, created_at, updated_at
             FROM session_notes
             WHERE coach_id = ?
             ORDER BY created_at ASC
             LIMIT 1000`,
          )
          .bind(coach_id)
          .all<Record<string, unknown>>();
        if (!results || results.length === 0) break;

        const ndjson = results.map((r) => JSON.stringify(r)).join("\n");
        const key = `archives/session-notes/${coach_id}/notes-${Date.now()}-${i}.ndjson.gz`;
        await putGzippedNdjson(requirePrivateR2(env), key, ndjson, {
          coachId:    coach_id,
          rowCount:   String(results.length),
          archivedAt: new Date().toISOString(),
        });

        await deleteByIdsChunked(env.DB_SESSIONS, "session_notes", results.map((r) => r.id as string));
        archivedTotal += results.length;

        if (results.length < 1000) break;
      }
    }
    if (archivedTotal > 0) {
      log.info("session_notes_archived", { coaches: coaches.length, rows: archivedTotal, batchesUsed });
    }
    if (batchesUsed >= SESSION_NOTES_ARCHIVE_BATCH_BUDGET) {
      log.warn("session_notes_archive_batch_budget_reached", {
        batchesUsed,
        budget: SESSION_NOTES_ARCHIVE_BATCH_BUDGET,
      });
      return true;
    }
    return false;
  } catch (err) {
    log.error("session_notes_archive_failed", { err });
    return false;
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
//        - Fetch the live D1 rows
//        - READ the existing R2 archive and UNION it with the live rows
//          (deduped by id) — the R2 key is deterministic, so writing the
//          live rows alone would clobber anything a prior run archived there
//        - Compute (and INSERT OR REPLACE) the per-category summary from the
//          MERGED set
//        - Stream the merged NDJSON to R2 at
//          archives/transactions/<userId>/<month>.ndjson.gz
//        - DELETE the (live) raw rows (FTS5 triggers cascade automatically)
//
// Idempotency: the R2 key is deterministic, but the write is read-modify-write
// (union with the existing object), NOT a blind overwrite — a backdated txn
// landing in an already-archived-and-deleted month, or a partial
// (non-transactional) delete, must never destroy previously-archived rows.
// Summary upsert uses INSERT OR REPLACE keyed on (user_id, month,
// category_key), recomputed from the merged set. The DELETE runs against an
// explicit list of ids so it can't race a concurrent sync that just landed new
// rows for an old date.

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

export interface RawTxn {
  id:                string;
  user_id:           string;
  account_id:        string;
  category_id:       string | null;
  date:              string;
  amount_cents:      number;
  merchant_name:     string | null;
  name:              string;
  pending:           number;
  notes:             string | null;
  plaid_transaction_id: string | null;
  is_manual:         number;
  created_at:        string;
}

/** Per-category rollup persisted to transaction_monthly_summary. Plaid sign
 *  convention: positive amount_cents = outflow (spend), negative = inflow
 *  (income); income_cents stores the positive magnitude so report code never
 *  has to flip signs. */
interface CategorySummary {
  txn_count:    number;
  total_cents:  number;
  spend_cents:  number;
  income_cents: number;
}

/**
 * Union previously-archived rows with the live D1 rows for the SAME
 * (user, month), deduped by transaction id — the live D1 row wins on conflict
 * (it is the fresher copy of an edited/re-categorized transaction). Rows that
 * exist ONLY in the prior archive are preserved: the R2 key is deterministic,
 * so writing the live rows alone would permanently destroy every row a
 * previous run archived there (the backdated-into-an-archived-month and
 * partial-delete data-loss paths, LIFE). Output is sorted date-descending for
 * deterministic bytes; the read side re-sorts regardless.
 */
export function mergeArchivedTxns(existing: RawTxn[], current: RawTxn[]): RawTxn[] {
  const byId = new Map<string, RawTxn>();
  for (const r of existing) byId.set(r.id, r);
  for (const r of current) byId.set(r.id, r); // live D1 row wins on conflict
  return Array.from(byId.values()).sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0,
  );
}

/** Fold rows into per-category summary buckets keyed by category_id (null →
 *  "__uncat__"). Computed from the MERGED archive set so the permanent
 *  aggregate reflects every transaction ever archived for the month, not just
 *  the rows currently live in D1. */
export function summarizeByCategory(rows: RawTxn[]): Map<string, CategorySummary> {
  const buckets = new Map<string, CategorySummary>();
  for (const r of rows) {
    const key = r.category_id ?? "__uncat__";
    const b = buckets.get(key) ?? { txn_count: 0, total_cents: 0, spend_cents: 0, income_cents: 0 };
    b.txn_count   += 1;
    b.total_cents += r.amount_cents;
    if (r.amount_cents > 0) b.spend_cents  += r.amount_cents;
    else                    b.income_cents += -r.amount_cents;
    buckets.set(key, b);
  }
  return buckets;
}

/**
 * Read the existing NDJSON archive for a (user, month), if any, so the nightly
 * sweep can MERGE rather than clobber. Mirrors the export read side
 * (app/api/transactions/export loadFromArchive): probes the gzipped key then
 * the legacy uncompressed key, each private-bucket-first with a legacy
 * public-bucket fallback, and decompresses when the object carries
 * Content-Encoding: gzip. A GET miss (first archive for the month) returns []
 * → the merge is a no-op and the write behaves exactly like a fresh archive.
 * Malformed lines are skipped, never fatal — one bad row must not block the
 * month's archive.
 */
async function readArchivedTxns(env: DailyCronEnv, userId: string, month: string): Promise<RawTxn[]> {
  const gzKey  = `archives/transactions/${userId}/${month}.ndjson.gz`;
  const rawKey = `archives/transactions/${userId}/${month}.ndjson`;
  let obj = await r2GetPrivate(env, gzKey);
  if (!obj) obj = await r2GetPrivate(env, rawKey);
  if (!obj) return [];
  const text = obj.httpMetadata?.contentEncoding === "gzip"
    ? await new Response(
        // Workers + DOM stream types disagree at the edges; the runtime
        // contract (R2 body → DecompressionStream → text) is correct.
        (obj.body as unknown as ReadableStream).pipeThrough(
          new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
        ) as unknown as ReadableStream,
      ).text()
    : await obj.text();
  const out: RawTxn[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as RawTxn);
    } catch {
      // skip malformed archive line — never fail the archive on one bad row
    }
  }
  return out;
}

async function archiveOldTransactions(env: DailyCronEnv): Promise<boolean> {
  const cutoffDate = archiveCutoffMonth(); // YYYY-MM-01

  let groupsProcessed = 0;
  let rowsArchived    = 0;

  try {
    // Find candidate (user_id, month) groups. Outer LIMIT bounds work;
    // the user_id-leading index makes this cheap even at scale.
    // Cross-user scan — candidate (user_id, month) groups live across all
    // ledger shards (one today). Pull up to the cap per shard, then merge and
    // re-apply month-ASC + the overall cap so the batch stays bounded.
    const groupRows: ArchiveGroup[] = [];
    for (const ledger of allLedgerShards(env)) {
      const { results } = await ledger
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
      if (results?.length) groupRows.push(...results);
    }
    const groups = groupRows
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(0, TRANSACTION_ARCHIVE_MAX_GROUPS);

    for (const g of groups) {
      try {
        const archived = await archiveOneUserMonth(env, g.user_id, g.month);
        rowsArchived += archived;
        groupsProcessed++;
      } catch (err) {
        // Log + skip this group — a partial failure shouldn't poison the
        // whole batch. The group will be retried on the next cron run.
        log.error("archive_user_month_failed", { userId: g.user_id, month: g.month, err });
      }
    }

    // Visibility for backlog drift — if groupsRemaining stays > 0 for many
    // days in a row, raise TRANSACTION_ARCHIVE_MAX_GROUPS or move to a queue.
    //
    // The unbounded COUNT over a GROUP-BY subquery is a full scan of every
    // pre-cutoff transaction across all shards — expensive as the ledger grows.
    // We only NEED it when the candidate scan hit the cap (there might be more
    // groups than we pulled). When it returned UNDER the cap, that scan already
    // saw the entire backlog, so the remaining count is exactly what we didn't
    // process this run — no second scan required (the steady-state path).
    let groupsRemaining = 0;
    if (groups.length >= TRANSACTION_ARCHIVE_MAX_GROUPS) {
      for (const ledger of allLedgerShards(env)) {
        const backlogRow = await ledger
          .prepare(
            `SELECT COUNT(*) AS n FROM (
               SELECT 1 FROM transactions
               WHERE date < ?
               GROUP BY user_id, substr(date, 1, 7)
             )`,
          )
          .bind(cutoffDate)
          .first<{ n: number }>();
        groupsRemaining += backlogRow?.n ?? 0;
      }
    } else {
      groupsRemaining = groups.length - groupsProcessed;
    }
    await env.KV_CACHE.put(
      "metrics:archiveBacklogGroups",
      JSON.stringify({ groupsRemaining, at: new Date().toISOString() }),
      { expirationTtl: 60 * 60 * 36 },
    ).catch((err) => log.warn("kv_put_archive_backlog_failed", { err }));

    // Archive-health record for the stall detector (checkArchiveStall in
    // cost-alerts.ts). A "stalled" night = candidate groups existed past the
    // cutoff but ZERO were archived — every group failed. The consecutive-day
    // counter lives in the record itself; a single bad night (transient R2
    // blip) doesn't alert, two in a row does. A run where this function
    // throws before reaching here leaves the record to go stale, which the
    // detector also flags — so crash-looping archival can't hide. Written
    // every run (even with nothing to archive) so freshness == cron health.
    const stalled = groups.length > 0 && groupsProcessed === 0;
    let stalledDays = 0;
    if (stalled) {
      const prev = await env.KV_CACHE
        .get<{ stalledDays?: number }>("metrics:archiveHealth", "json")
        .catch(() => null);
      stalledDays = (prev?.stalledDays ?? 0) + 1;
    }
    await env.KV_CACHE.put(
      "metrics:archiveHealth",
      JSON.stringify({
        stalledDays,
        groupsProcessed,
        rowsArchived,
        groupsRemaining,
        at: new Date().toISOString(),
      }),
      { expirationTtl: 60 * 60 * 24 * 7 },
    ).catch((err) => log.warn("kv_put_archive_health_failed", { err }));

    if (groups.length === 0) return false;

    log.info("transactions_archive", {
      groups: groupsProcessed,
      rows: rowsArchived,
      backlog: groupsRemaining,
      cutoff: cutoffDate,
    });
    return groups.length >= TRANSACTION_ARCHIVE_MAX_GROUPS;
  } catch (err) {
    log.error("transactions_archive_failed", { err });
    return false;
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

  // Per-user operation — every read/write below targets this user's ledger.
  const ledger = ledgerForUser(userId, env);

  const { results: rows } = await ledger
    .prepare(
      `SELECT id, user_id, account_id, category_id, date, amount_cents,
              merchant_name, name, pending, notes,
              plaid_transaction_id, is_manual, created_at
       FROM transactions
       WHERE user_id = ? AND date >= ? AND date < ?`,
    )
    .bind(userId, monthStart, next)
    .all<RawTxn>();

  if (!rows || rows.length === 0) return 0;

  // 1. Read the EXISTING archive for this (user, month) and UNION it with the
  //    live D1 rows (read-modify-write). The R2 key is deterministic, so a
  //    blind overwrite would DESTROY every row a previous run archived here —
  //    which happens whenever a backdated transaction lands in an
  //    already-archived-and-deleted month, or a prior run's non-transactional
  //    delete only partially completed. Deduped by id, live D1 row winning.
  const existing = await readArchivedTxns(env, userId, month);
  const merged = mergeArchivedTxns(existing, rows);

  // 2. Write the MERGED set to R2 as gzipped NDJSON — the PRIVATE bucket
  //    (plaintext transaction history must never land in the publicly-served
  //    bucket, LIFE-1). Read sides (transaction export routes + the GDPR
  //    export) probe `.gz` first and fall back to the legacy public-bucket
  //    location for pre-migration objects.
  const ndjson = merged.map((r) => JSON.stringify(r)).join("\n");
  const key = `archives/transactions/${userId}/${month}.ndjson.gz`;
  await putGzippedNdjson(requirePrivateR2(env), key, ndjson, {
    userId,
    month,
    rowCount: String(merged.length),
    archivedAt: new Date().toISOString(),
  });

  // 3. Recompute the per-category summary from the MERGED set (never the live
  //    D1 rows alone) so a backdated-month re-run can't shrink the "kept
  //    forever" aggregate to just the newly-inserted rows. INSERT OR REPLACE
  //    keyed on (user_id, month, category_key) converges on the full total.
  const buckets = summarizeByCategory(merged);
  const summaryStmts = Array.from(buckets.entries()).map(([categoryKey, b]) =>
    ledger
      .prepare(
        `INSERT OR REPLACE INTO transaction_monthly_summary
           (user_id, month, category_key, txn_count, total_cents, spend_cents, income_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(userId, month, categoryKey, b.txn_count, b.total_cents, b.spend_cents, b.income_cents),
  );
  if (summaryStmts.length > 0) {
    await ledger.batch(summaryStmts);
  }

  // 4. Purge the rows' Vectorize embeddings BEFORE deleting the rows — once
  //    the ledger rows are gone no purge path can reach these ids (account
  //    deletion scans live rows only). Best-effort: a Vectorize failure logs
  //    and the archive proceeds (retention must not stall on the vector
  //    store), accepting a residue the next deletion attempt can't recover —
  //    hence the log is error-level.
  if (env.VECTORIZE) {
    try {
      // ≤100 ids per deleteByIds call — Vectorize's hard cap (error 40007).
      const { deleteVectorsByIdChunked } = await import("@/lib/ai/embeddings");
      await deleteVectorsByIdChunked(env.VECTORIZE, rows.map((r) => r.id));
    } catch (err) {
      log.error("archive_vector_purge_failed", { userId, month, count: rows.length, err });
    }
  }

  // 5. Delete the raw rows. FTS5 triggers cascade the index automatically.
  await deleteByIdsChunked(ledger, "transactions", rows.map((r) => r.id));

  return rows.length;
}

