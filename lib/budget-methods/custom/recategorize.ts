/**
 * Post-override recategorization: after a coach customizes a client's
 * template snapshot, the client's last 30 days of spend are re-judged
 * against the NEW bucket set.
 *
 * Rules (specs/budget-methods.md, Sprint 4):
 *   - Manual mappings are never touched — the client's own assignments win.
 *   - Mappings older than the 30-day window are kept as-is (historical data
 *     is never deleted; an archived/removed bucket renders as "Archived").
 *   - Re-assigned rows are written with source='override-recat' so they're
 *     distinguishable from first-pass AI rows.
 *
 * Runs fire-and-forget from the override route (void …catch), same
 * background convention as the coach-notification emails.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { logger } from "@/lib/log";
import { mapTransactionsToCustomBuckets } from "@/lib/budget-methods/custom/categorize";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import {
  dbGetCustomClientSetup,
  type CustomMappingSource,
} from "@/lib/budget-methods/custom/setup";

const log = logger.child({ module: "budget-methods.custom.recategorize" });

const WINDOW_DAYS = 30;
const MAX_TXNS = 200;

/**
 * Re-map the client's last 30 days of non-manually-mapped spend against
 * their (just-updated) snapshot buckets. Returns how many rows were written.
 */
export async function recategorizeRecentTransactions(
  env: CompoundEnv,
  userId: string,
): Promise<number> {
  // AI opt-out (Privacy Policy §9) — rows keep their existing mappings.
  if (await isAiOptedOut(userId, env)) return 0;

  const setup = await dbGetCustomClientSetup(env.DB_CORE, userId);
  if (!setup) return 0;

  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers([userId], env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  const [txns, mappings] = await Promise.all([
    ledgerForUser(userId, env)
      .prepare(
        `SELECT id, COALESCE(merchant_name, name) AS merchant, amount_cents
         FROM transactions
         WHERE user_id = ? AND date >= ? AND amount_cents > 0${cashExcl.sql}
         ORDER BY date DESC LIMIT ?`,
      )
      .bind(userId, since, ...cashExcl.binds, MAX_TXNS)
      .all<{ id: string; merchant: string | null; amount_cents: number }>(),
    env.DB_CORE
      .prepare(`SELECT transaction_id, source FROM custom_method_mappings WHERE user_id = ?`)
      .bind(userId)
      .all<{ transaction_id: string; source: CustomMappingSource }>(),
  ]);

  const sourceByTxn = new Map((mappings.results ?? []).map((m) => [m.transaction_id, m.source]));
  // Manual assignments survive an override; everything else is re-judged.
  const toRemap = (txns.results ?? []).filter((t) => sourceByTxn.get(t.id) !== "manual");
  if (toRemap.length === 0) return 0;

  const buckets = setup.snapshot.buckets
    .filter((b) => !b.archived)
    .map((b) => ({
      id:                  b.id,
      name:                b.name,
      description:         b.description,
      exampleTransactions: b.example_transactions,
    }));

  const { results: mapped } = await mapTransactionsToCustomBuckets(
    env,
    toRemap.map((t) => ({ id: t.id, merchant: t.merchant ?? "Unknown", amountCents: t.amount_cents })),
    buckets,
  );

  const writes = [];
  for (const [txnId, r] of mapped) {
    if (!r.bucketId) continue;
    writes.push(
      env.DB_CORE
        .prepare(
          `INSERT INTO custom_method_mappings (id, user_id, transaction_id, bucket_id, source, confidence)
           VALUES (?, ?, ?, ?, 'override-recat', ?)
           ON CONFLICT(user_id, transaction_id) DO UPDATE SET
             bucket_id  = excluded.bucket_id,
             source     = excluded.source,
             confidence = excluded.confidence
           WHERE custom_method_mappings.source != 'manual'`,
        )
        .bind(crypto.randomUUID(), userId, txnId, r.bucketId, r.confidence),
    );
  }
  if (writes.length > 0) {
    await env.DB_CORE.batch(writes);
    // Re-stamp semantic-search metadata for the remapped rows (best-effort).
    const remappedIds = [...mapped.entries()].filter(([, r]) => r.bucketId).map(([id]) => id);
    void import("@/lib/budget-methods/mapping")
      .then(({ refreshTransactionEmbeddings }) => refreshTransactionEmbeddings(env, userId, remappedIds))
      .catch(() => { /* covered by the nightly backfill */ });
  }
  log.info("recategorized", { userId, remapped: writes.length, considered: toRemap.length });
  return writes.length;
}
