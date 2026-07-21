/**
 * One-time recurring_streams enrichment backfill (migration 0140/0141).
 *
 * `syncRecurringStreams` (lib/plaid/recurring.ts) is a FULL-REPLACEMENT sync
 * per item — every call re-upserts every stream Plaid currently reports, not
 * a delta. That means simply re-calling it for existing items backfills the
 * three columns the migration added (`pfc_confidence`, `is_user_modified`,
 * `last_user_modified_at`) with zero new sync logic — this file is purely
 * the "walk every item and re-trigger it once" driver.
 *
 * Deliberately does NOT pre-filter on Compound Plus / PLAID_RECURRING_ENABLED
 * — `syncRecurringStreams` already gates on both internally (the single
 * source of truth for that eligibility logic), so this walks EVERY
 * non-disconnected Plaid item and lets the function no-op the ones that
 * aren't eligible. Cheap (one D1 read + early return) and can't drift from
 * the real gate.
 *
 * COST NOTE — Recurring Transactions bills per connected account/MONTH (a
 * subscription, not per-call — see app/api/plaid/recurring/sync/route.ts's
 * header), so re-triggering an already-initialized item adds no marginal
 * Plaid cost.
 *
 * Bounded + resumable, mirroring src/workers/cron/vectorize-backfill.ts: at
 * most `sliceBudget` items per call, KV cursor keyed on the item's `item_id`
 * (UNIQUE column — safe keyset pagination), completion flag once every item
 * has been walked. This is a genuine ONE-OFF (unlike the Vectorize backfill,
 * every future sync already writes the new columns going forward — see
 * lib/plaid/recurring.ts), so there is no nightly-cron wrapper here — drive
 * it to completion via POST /api/jobs/recurring-pfc-backfill and then forget
 * about it; repeated calls after completion are a no-op.
 *
 * KV keys:
 *   recurring_pfc_backfill_complete — "1" once every item has been walked.
 *   recurring_pfc_backfill_cursor   — last-attempted item_id (string).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { syncRecurringStreams } from "@/lib/plaid/recurring";
import { classifyPlaidError } from "@/lib/plaid";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.recurring-pfc-backfill" });

const COMPLETE_KEY = "recurring_pfc_backfill_complete";
const CURSOR_KEY   = "recurring_pfc_backfill_cursor";

/** D1 page size per read — separate from the (usually larger) slice budget so
 *  one D1 round trip never tries to bind an unreasonable LIMIT. */
const PAGE = 100;

/**
 * One resumable slice of the backfill. Advances the cursor past an item
 * whether or not its sync succeeded (a permanently-erroring item — e.g.
 * needs_reauth — would otherwise stall the walk forever; it'll pick up the
 * new columns naturally the next time it syncs via its normal webhook).
 * Errors are logged and counted, never thrown — a bad item can't abort the
 * rest of the slice.
 */
export async function runRecurringPfcBackfillSlice(
  env: CompoundEnv,
  sliceBudget: number,
): Promise<{ complete: boolean; processed: number; failed: number }> {
  if (await env.KV_CACHE.get(COMPLETE_KEY)) return { complete: true, processed: 0, failed: 0 };

  let cursor = (await env.KV_CACHE.get(CURSOR_KEY)) ?? "";
  let budget = sliceBudget;
  let processed = 0;
  let failed = 0;

  while (budget > 0) {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT item_id FROM plaid_items
         WHERE status != 'disconnected' AND item_id > ?
         ORDER BY item_id LIMIT ?`,
      )
      .bind(cursor, Math.min(budget, PAGE))
      .all<{ item_id: string }>();
    const itemIds = (results ?? []).map((r) => r.item_id);

    if (itemIds.length === 0) {
      await env.KV_CACHE.put(COMPLETE_KEY, "1");
      await env.KV_CACHE.delete(CURSOR_KEY);
      log.info("backfill_complete", { processedThisRun: processed, failedThisRun: failed });
      return { complete: true, processed, failed };
    }

    for (const itemId of itemIds) {
      try {
        await syncRecurringStreams(itemId, env);
      } catch (err) {
        const info = classifyPlaidError(err);
        log.error("recurring_pfc_backfill_item_failed", { itemId, code: info.errorCode });
        failed++;
      }
      processed++;
      cursor = itemId;
    }
    budget -= itemIds.length;
  }

  await env.KV_CACHE.put(CURSOR_KEY, cursor);
  log.info("backfill_progress", { processedThisRun: processed, failedThisRun: failed, cursor });
  return { complete: false, processed, failed };
}
