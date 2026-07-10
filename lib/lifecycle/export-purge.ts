/**
 * GDPR export purge — R2 object + data_exports row lifecycle cleanup.
 *
 * requestDataExport / processOneExport (lib/lifecycle/data-export.ts) write a
 * completed export's file to the PRIVATE R2 bucket and leave both the object
 * and its data_exports row in place indefinitely — the download route only
 * 410s the DOWNLOAD LINK after DOWNLOAD_TTL_DAYS (7 days); it never removes
 * the object or the row. Without this sweep, every export ever requested
 * lives forever.
 *
 * purgeExpiredDataExports runs from the DAILY cron (src/workers/cron/daily.ts,
 * consumer worker — no Next.js request context, so `env` is threaded
 * explicitly rather than via getEnvAsync(), matching every other function in
 * that file) and hard-deletes anything older than EXPORT_RETENTION_DAYS,
 * measured from completion when known (matching the download-TTL clock,
 * which is ALSO anchored at completion — `expiresAt` in processOneExport is
 * computed at the moment the row flips to 'completed') and falling back to
 * the request time for a row that never completed (failed / dead_letter / an
 * anomalously stale pending row).
 *
 * Deletion order is R2-object-then-row so a partial failure self-heals: if
 * the R2 delete throws, the row is left untouched and is picked up again by
 * the NEXT run (retrying the same R2 key is a harmless no-op once the object
 * is actually gone); if the R2 delete succeeds but the row delete then
 * fails, the row is retried too, and the repeat R2 delete attempt is again a
 * no-op. The reverse order (row first) would risk an orphaned R2 object with
 * nothing left in D1 to ever find it again.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { r2DeletePrivateAndLegacy, type R2SplitEnv } from "@/lib/r2-private";
import { logger } from "@/lib/log";

const log = logger.child({ module: "lifecycle.export-purge" });

/** How long a data_exports row (and its R2 object, if any) survives past
 *  completion — or the request time, for a row that never completed —
 *  before this sweep hard-deletes both. Generous past the 7-day
 *  DOWNLOAD_TTL_DAYS download-link window (lib/lifecycle/data-export.ts) so
 *  a slow-to-notice user still has ample time to grab their file before the
 *  object is gone. */
export const EXPORT_RETENTION_DAYS = 30;

/** Rows purged per cron run — bounded so a large backlog (e.g. the first run
 *  after this sweep ships) drains gradually instead of one giant batch. */
const PURGE_BATCH_LIMIT = 100;

export interface ExportPurgeEnv extends R2SplitEnv {
  DB_CORE: D1Database;
}

export interface ExportPurgeResult {
  /** Candidate rows found this run (≤ PURGE_BATCH_LIMIT). */
  scanned: number;
  /** Rows whose R2 object (if any) + D1 row were both removed. */
  purged: number;
  /** Of `purged`, how many actually had an R2 object to delete. */
  r2Deleted: number;
  /** Rows left in place for the next run to retry (the R2 delete threw). */
  failed: number;
}

const EMPTY_RESULT: ExportPurgeResult = { scanned: 0, purged: 0, r2Deleted: 0, failed: 0 };

/**
 * Find data_exports rows past EXPORT_RETENTION_DAYS (from completion, or the
 * request time if the row never completed), delete each row's R2 object (if
 * any), then hard-delete the row. Best-effort per row — one row's failure
 * never blocks the rest of the batch. Never throws.
 */
export async function purgeExpiredDataExports(env: ExportPurgeEnv): Promise<ExportPurgeResult> {
  const cutoff = new Date(Date.now() - EXPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  let rows: Array<{ id: string; file_url: string | null }>;
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, file_url FROM data_exports
         WHERE status != 'processing'
           AND COALESCE(completed_at, requested_at) < ?
         ORDER BY COALESCE(completed_at, requested_at) ASC
         LIMIT ?`,
      )
      .bind(cutoff, PURGE_BATCH_LIMIT)
      .all<{ id: string; file_url: string | null }>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("purge_query_failed", { err });
    return EMPTY_RESULT;
  }
  if (rows.length === 0) return EMPTY_RESULT;

  let purged = 0, r2Deleted = 0, failed = 0;
  for (const row of rows) {
    try {
      if (row.file_url) {
        // Object delete BEFORE the row delete (see module doc) — a thrown
        // delete here leaves the row in place for the next run to retry.
        await r2DeletePrivateAndLegacy(env, [row.file_url]);
        r2Deleted++;
      }
      // Guard on status so a razor-thin race with claimNextExportJob (which
      // only ever claims 'pending' rows, and only a row with no file_url
      // could still be 'pending' this old) can never delete a row a
      // concurrent worker just started reprocessing.
      await env.DB_CORE
        .prepare(`DELETE FROM data_exports WHERE id = ? AND status != 'processing'`)
        .bind(row.id)
        .run();
      purged++;
    } catch (err) {
      failed++;
      log.error("purge_row_failed", { exportId: row.id, err });
      // Row is left as-is — retried on the next run.
    }
  }

  log.info("data_exports_purged", { scanned: rows.length, purged, r2Deleted, failed });
  return { scanned: rows.length, purged, r2Deleted, failed };
}
