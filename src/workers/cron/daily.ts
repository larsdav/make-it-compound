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
  PLAID_ENRICH_ENABLED?: string;
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  FMP_API_KEY?: string;
}

const D1_WARN_GB = 8;
const D1_AUTO_SHARD_GB = 9.5;
const D1_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
const VECTORIZE_WARN = 4_500_000;
const AUDIT_RETENTION_DAYS = 90;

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
  // checkD1Sizes runs first because checkCostThresholds reads its KV output
  // (`metrics:dbSizeBytes`) to decide whether to fire the D1 size alert.
  await checkD1Sizes(env);
  await Promise.allSettled([
    archiveOldAuditLogs(env),
    archiveOldTransactions(env),
    checkVectorizeQuota(env),
    cleanupNotifications(env),
    checkCostThresholds(env),
    notifyUpcomingBills(env),
    notifyCoachesWithoutSubscription(env),
    retryTransferPairing(env),
    runEnrichDrainCron(env as unknown as import("@/lib/db/env").CompoundEnv),
    // runFundMetricsDrainCron(env as unknown as import("@/lib/db/env").CompoundEnv), // paused with holdings feature
  ]);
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
    const since = new Date(Date.now() - 1 * 86_400_000).toISOString().split("T")[0];
    const { results } = await env.DB_LEDGER
      .prepare(
        `SELECT DISTINCT user_id FROM transactions
         WHERE date >= ?
         LIMIT 500`,
      )
      .bind(since)
      .all<{ user_id: string }>();
    if (!results?.length) return;

    const { runPairingForUser } = await import("@/lib/plaid/sync");
    for (const row of results) {
      await runPairingForUser(row.user_id, env as unknown as Parameters<typeof runPairingForUser>[1]).catch((err) =>
        console.error("[cron.transfer-pairing]", row.user_id, err instanceof Error ? err.message : err),
      );
    }
  } catch (err) {
    console.error("[cron.transfer-pairing] outer:", err instanceof Error ? err.message : err);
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
        `SELECT cp.id AS coach_id, cp.display_name, cp.approved_at, p.full_name
           FROM coach_profiles cp
           LEFT JOIN profiles p ON p.id = cp.id
          WHERE cp.application_status = 'approved'
            AND cp.approved_at IS NOT NULL
            AND cp.approved_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM coach_subscriptions cs
               WHERE cs.user_id = cp.id
                 AND cs.status IN ('active','trialing','past_due')
            )
          LIMIT 200`,
      )
      .bind(cutoff)
      .all<{ coach_id: string; display_name: string; approved_at: string; full_name: string | null }>();

    if (!results?.length) return;

    // Admin client for email lookups — auth.users isn't in D1.
    const { createAdminClient } = await import("@/lib/auth/admin");
    const { sendCoachActivationReminderEmail } = await import("@/lib/email");
    const admin = createAdminClient();

    for (const row of results) {
      const dedupKey = `coach:activation_reminder:${row.coach_id}`;
      const already  = await env.KV_CACHE.get(dedupKey);
      if (already) continue;

      const userRes = await admin.auth.admin.getUserById(row.coach_id).catch(() => null);
      const email   = userRes?.data?.user?.email;
      if (!email) continue;

      const daysApproved = Math.floor((Date.now() - new Date(row.approved_at).getTime()) / 86_400_000);
      try {
        await sendCoachActivationReminderEmail({
          email,
          coachName:    row.full_name ?? row.display_name,
          daysApproved,
        });
        // 1-year TTL keeps the dedup record around long enough to never re-send.
        await env.KV_CACHE.put(dedupKey, new Date().toISOString(), { expirationTtl: 365 * 86_400 });
      } catch (err) {
        console.error("[cron.coach-activation] send failed for", row.coach_id, err instanceof Error ? err.message : err);
      }
    }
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

const BILL_NOTIFY_USER_CAP   = 500;
const BILL_NOTIFY_LOOKAHEAD  = 3;     // days from today

async function notifyUpcomingBills(env: DailyCronEnv): Promise<void> {
  try {
    // Lazy imports — recurring.ts is heavy and only needed here. Keeps the
    // cron worker startup time small.
    const { computeAllRecurring } = await import("@/lib/recurring");

    // Pull distinct user_ids that had ANY transaction in the last 60 days.
    // Users with no recent activity won't have meaningful recurring data.
    const sixtyDaysAgo = new Date(Date.now() - 60 * 86_400_000)
      .toISOString().split("T")[0]!;
    const { results: activeUsers } = await env.DB_LEDGER
      .prepare(
        `SELECT DISTINCT user_id FROM transactions
         WHERE date >= ? LIMIT ?`,
      )
      .bind(sixtyDaysAgo, BILL_NOTIFY_USER_CAP)
      .all<{ user_id: string }>();

    if (!activeUsers || activeUsers.length === 0) return;

    const now      = new Date();
    const today    = now.getUTCDate();
    const month    = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const cutoffDay = today + BILL_NOTIFY_LOOKAHEAD;

    let notified = 0;
    for (const { user_id } of activeUsers) {
      try {
        const bills = await computeAllRecurring(user_id, env as unknown as Parameters<typeof computeAllRecurring>[1]);
        const due = bills.filter((b) =>
          !b.seenThisMonth
          && b.typicalDay >= today
          && b.typicalDay <= cutoffDay
          && b.frequencyMonths === 1, // only monthly bills — others handled by forecast
        );
        if (due.length === 0) continue;

        for (const bill of due) {
          // Deterministic id derived from (user, month, merchant). Stable
          // across re-runs so INSERT OR IGNORE keeps the dedup honest.
          const idSeed = `${user_id}|${month}|${bill.merchant}`;
          const idHash = await hashId(idSeed);
          const id     = `bill_due_${idHash}`;
          const body   = `${bill.merchant} (≈ $${(bill.typicalCents / 100).toFixed(2)}) typically charges around day ${bill.typicalDay}.`;

          await env.DB_NOTIFS
            .prepare(
              `INSERT OR IGNORE INTO notifications
                 (id, user_id, type, title, body, action_url, metadata)
               VALUES (?, ?, 'system', ?, ?, '/app/bills', ?)`,
            )
            .bind(
              id, user_id,
              `Bill coming up: ${bill.merchant}`,
              body,
              JSON.stringify({ subtype: "bill_due", merchant: bill.merchant, month, typical_day: bill.typicalDay }),
            )
            .run();
          notified++;
        }
      } catch (err) {
        console.error("[daily-cron] bill reminder for user failed:", user_id, err instanceof Error ? err.message : err);
      }
    }

    console.log(`[daily-cron] bill reminders: notified=${notified} across users=${activeUsers.length}`);
  } catch (err) {
    console.error("[daily-cron] notifyUpcomingBills failed:", err instanceof Error ? err.message : err);
  }
}

/**
 * Stable short hash for a notification id seed. Uses Web Crypto SHA-256
 * (available in Workers runtime) and takes the first 16 hex chars — plenty
 * of entropy for per-(user, month, merchant) dedup.
 */
async function hashId(seed: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
  return Array.from(new Uint8Array(buf))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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
  for (let i = 0; i < 50; i++) {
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
    const key = `archives/audit/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/audit-${Date.now()}-${i}.ndjson`;
    await env.R2.put(key, ndjson, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });

    const ids = results.map((r) => r.id as string);
    const placeholders = ids.map(() => "?").join(",");
    await env.DB_AUDIT
      .prepare(`DELETE FROM audit_log WHERE id IN (${placeholders})`)
      .bind(...ids)
      .run();

    if (results.length < 1000) break;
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
    const key = `archives/webhooks/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/webhooks-${Date.now()}-${i}.ndjson`;
    await env.R2.put(key, ndjson, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });

    const ids = results.map((r) => r.id as string);
    const placeholders = ids.map(() => "?").join(",");
    await env.DB_AUDIT
      .prepare(`DELETE FROM webhook_events WHERE id IN (${placeholders})`)
      .bind(...ids)
      .run();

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
    const key = `archives/email-events/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/email-events-${Date.now()}-${i}.ndjson`;
    await env.R2.put(key, ndjson, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });

    const ids = results.map((r) => r.id as string);
    const placeholders = ids.map(() => "?").join(",");
    await env.DB_AUDIT
      .prepare(`DELETE FROM email_events WHERE id IN (${placeholders})`)
      .bind(...ids)
      .run();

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

    console.log(
      "[daily-cron] transactions archive:",
      `groups=${groupsProcessed}`,
      `rows=${rowsArchived}`,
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

  // 1. Write to R2 as NDJSON. Key is deterministic — re-running overwrites
  //    cleanly, and a half-finished archive is recovered on the next tick.
  const ndjson = rows.map((r) => JSON.stringify(r)).join("\n");
  const key = `archives/transactions/${userId}/${month}.ndjson`;
  await env.R2.put(key, ndjson, {
    httpMetadata: { contentType: "application/x-ndjson" },
    customMetadata: {
      userId,
      month,
      rowCount: String(rows.length),
      archivedAt: new Date().toISOString(),
    },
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
  //    Chunk to keep each DELETE statement under D1's parameter limit (100).
  const ids = rows.map((r) => r.id);
  const CHUNK = 80;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    await env.DB_LEDGER
      .prepare(`DELETE FROM transactions WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .run();
  }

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
