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

interface DailyCronEnv {
  DB_CORE: D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT: D1Database;
  DB_SESSIONS: D1Database;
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
  // Optional admin email for alerts (no email send here; we cache a flag in KV).
  ADMIN_ALERT_EMAIL?: string;
}

const D1_WARN_GB = 8;
const D1_AUTO_SHARD_GB = 9.5;
const D1_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
const VECTORIZE_WARN = 4_500_000;
const AUDIT_RETENTION_DAYS = 90;

export async function runDailyCron(env: DailyCronEnv): Promise<void> {
  await Promise.allSettled([
    checkD1Sizes(env),
    archiveOldAuditLogs(env),
    checkVectorizeQuota(env),
    cleanupNotifications(env),
  ]);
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

    const dismissed = await env.DB_CORE
      .prepare(
        "DELETE FROM notifications WHERE dismissed_at IS NOT NULL AND dismissed_at < ?",
      )
      .bind(dismissedCutoff)
      .run();

    const stale = await env.DB_CORE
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

  // Same logic for webhook_events that have reached terminal state.
  for (let i = 0; i < 20; i++) {
    const { results } = await env.DB_AUDIT
      .prepare(
        `SELECT id, source, payload_hash, webhook_type, webhook_code, item_id,
                raw_payload, status, attempts, last_error,
                received_at, processed_at
         FROM webhook_events
         WHERE received_at < ?
           AND status IN ('processed','dead_letter')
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
