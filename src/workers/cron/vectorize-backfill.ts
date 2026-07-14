/**
 * One-time Vectorize method-metadata backfill (Gap 9).
 *
 * Transactions indexed before the method-aware metadata schema (or never
 * indexed — the embedding pipeline was offline 2026-05-28 → 2026-06-11) get
 * re-embedded and upserted with the full schema: budgetMethod /
 * bucketOrCategory / methodSpecificId alongside the original fields.
 *
 * Bounded: at most BACKFILL_TXNS_PER_RUN transactions per cron invocation so
 * the nightly run never blows the worker CPU budget — the job resumes from a
 * KV cursor each night until done, then sets the completion flag and never
 * runs again. Re-running after completion is a no-op.
 *
 * KV keys:
 *   vectorize_method_backfill_complete — "1" once every user is processed.
 *   vectorize_method_backfill_cursor   — { u: lastUserId, t: lastTxnId }
 *     resume point (t = "" when starting a fresh user).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { allLedgerShards } from "@/lib/db/ledger";
import { refreshTransactionEmbeddings } from "@/lib/budget-methods/mapping";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.vectorize-backfill" });

const COMPLETE_KEY = "vectorize_method_backfill_complete";
const CURSOR_KEY   = "vectorize_method_backfill_cursor";

/** Per-run transaction cap (the Gap 9 contract: max 500 per cron run). */
const BACKFILL_TXNS_PER_RUN = 500;
/** Per-batch embed/upsert size within the run. */
const BATCH = 100;

interface Cursor {
  u: string; // last fully/partially processed user id
  t: string; // last processed transaction id within that user ("" = none)
}

/** Nightly wrapper — one bounded slice per cron invocation. */
export async function runVectorizeBackfillCron(env: CompoundEnv): Promise<void> {
  try {
    await runVectorizeBackfillSlice(env, BACKFILL_TXNS_PER_RUN);
  } catch (err) {
    // Best-effort: the cursor only advances after successful batches, so a
    // failed night resumes cleanly on the next run.
    log.error("backfill_failed", { err });
  }
}

/**
 * One resumable slice of the backfill. Also drivable on demand via
 * POST /api/jobs/vectorize-backfill (2026-07-14 — added to re-cover all
 * vectors after the Vectorize metadata indexes were created; filtered
 * queries only match vectors upserted AFTER their index exists, so the
 * whole ledger needed re-upserting and 500/night was a ~24-day wait).
 * Throws on failure — the cron wrapper logs, the jobs route 500s (both
 * resume cleanly from the cursor).
 */
export async function runVectorizeBackfillSlice(
  env: CompoundEnv,
  sliceBudget: number,
): Promise<{ complete: boolean; processed: number }> {
  {
    if (await env.KV_CACHE.get(COMPLETE_KEY)) return { complete: true, processed: 0 };
    const cursor = await env.KV_CACHE
      .get<Cursor>(CURSOR_KEY, "json")
      .catch(() => null);

    let budget = sliceBudget;
    let lastUser = cursor?.u ?? "";
    let lastTxn  = cursor?.t ?? "";
    let processed = 0;

    // NOTE: the per-user-id cursor assumes user ids order consistently across
    // shards; with ONE shard today that's trivially true. If the ledger
    // shards before this backfill completes, reset the cursor and let it
    // re-run (upserts are idempotent).
    for (const ledger of allLedgerShards(env)) {
      while (budget > 0) {
        // Next user at/after the cursor. `>` when the previous user finished,
        // `>=` while mid-user (lastTxn set).
        const userRow = await ledger
          .prepare(
            `SELECT user_id FROM transactions
             WHERE user_id ${lastTxn ? ">=" : ">"} ?
             GROUP BY user_id ORDER BY user_id LIMIT 1`,
          )
          .bind(lastUser)
          .first<{ user_id: string }>();
        if (!userRow) {
          // Shard drained — mark complete (single shard today).
          await env.KV_CACHE.put(COMPLETE_KEY, "1");
          await env.KV_CACHE.delete(CURSOR_KEY);
          log.info("backfill_complete", { processedThisRun: processed });
          return { complete: true, processed };
        }

        const userId = userRow.user_id;
        if (userId !== lastUser) lastTxn = ""; // fresh user — start from the top

        const { results } = await ledger
          .prepare(
            `SELECT id FROM transactions
             WHERE user_id = ? AND id > ?
             ORDER BY id LIMIT ?`,
          )
          .bind(userId, lastTxn, Math.min(budget, BACKFILL_TXNS_PER_RUN))
          .all<{ id: string }>();
        const ids = (results ?? []).map((r) => r.id);

        if (ids.length === 0) {
          // User drained — advance to the next one.
          lastUser = userId;
          lastTxn  = "";
          continue;
        }

        for (let i = 0; i < ids.length; i += BATCH) {
          await refreshTransactionEmbeddings(env, userId, ids.slice(i, i + BATCH));
        }
        budget    -= ids.length;
        processed += ids.length;
        lastUser   = userId;
        lastTxn    = ids[ids.length - 1]!;
      }
    }

    await env.KV_CACHE.put(CURSOR_KEY, JSON.stringify({ u: lastUser, t: lastTxn } satisfies Cursor));
    log.info("backfill_progress", { processedThisRun: processed, cursorUser: lastUser });
    return { complete: false, processed };
  }
}
