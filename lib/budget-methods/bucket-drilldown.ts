/**
 * Budget bucket drill-down for the three "standard exclusion" methods —
 * zero_based, custom, fifty_thirty_twenty. These all aggregate spend the same
 * way (compute*SpendForUsers): cash-flow charges only
 * (`amount_cents > 0` AND budgetSpendExclusionClause — transfers + user-flagged
 * one-offs removed), intersected with the method's mapping table. So the
 * drill-down reader mirrors that filter exactly and `spentCents` reconciles to
 * the bucket's on-screen spend bar.
 *
 * Envelope is the ONE exception ("explicit mapping wins" — all signs, no
 * exclusion) and lives in lib/budget-methods/envelope/setup.ts instead.
 *
 * Reads are HOUSEHOLD-scoped (Gap 2 partner view): the caller passes the budget
 * OWNER's id, and the drill-down expands to the owner's household so both
 * spouses' transactions mapped into the shared bucket appear — reconciling with
 * the household-aware bucket spend bar. Bucket NAMES still resolve under the
 * owner (the buckets are owner-defined); each transaction carries its `ownerId`
 * for per-member attribution.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import {
  getCashflowExcludedCategoryIdsForUsers,
  budgetSpendExclusionClause,
} from "@/lib/categories/system";
import { dbGetCustomClientSetup } from "@/lib/budget-methods/custom/setup";
import {
  FIFTY_THIRTY_TWENTY_BUCKETS,
  type FiftyThirtyTwentyBucket,
} from "@/lib/budget-methods/types";

export type BucketMappingSource = "manual" | "ai" | "rule";

export interface BucketDrilldownTxn {
  id: string;
  date: string;
  merchantName: string | null;
  name: string;
  amountCents: number;
  categoryId: string | null;
  accountId: string;
  notes: string | null;
  pending: boolean;
  logoUrl: string | null;
  createdAt: string;
  excludedFromRate: boolean;
  isManual: boolean;
  source: BucketMappingSource;
  /** The household member who owns this transaction — for "you vs partner"
   *  attribution in the drill-down. Equals the budget owner for solo users. */
  ownerId: string;
}

export interface BucketDrilldownResult {
  /** null when the bucket id doesn't resolve for this owner → 404 upstream. */
  bucketName: string | null;
  /** Sum of `transactions[].amountCents` — equals the method's spentBy* for
   *  this bucket (reconciliation contract). */
  spentCents: number;
  transactions: BucketDrilldownTxn[];
}

interface StandardTxnRow {
  id: string;
  user_id: string;
  date: string;
  merchant_name: string | null;
  name: string;
  amount_cents: number;
  category_id: string | null;
  account_id: string;
  notes: string | null;
  pending: number;
  merchant_logo_url: string | null;
  created_at: string;
  excluded_from_rate: number;
  is_manual: number;
}

/**
 * Month spend transactions for the whole household under the SHARED standard
 * filter (`amount_cents > 0` + budgetSpendExclusionClause, `date >= monthStart`)
 * — identical to the three compute*SpendForUsers helpers. Intersect the result
 * with a bucket's (household-wide) mapping set to get the drill-down.
 */
async function readStandardMonthSpendTxns(
  env: CompoundEnv,
  userIds: string[],
  monthStart: string,
): Promise<StandardTxnRow[]> {
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);
  const ph = userIds.map(() => "?").join(",");
  const { results } = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT id, user_id, date, merchant_name, name, amount_cents, category_id,
              account_id, notes, pending, merchant_logo_url, created_at,
              excluded_from_rate, is_manual
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
       ORDER BY date DESC, id DESC`,
    )
    .bind(...userIds, monthStart, ...cashExcl.binds)
    .all<StandardTxnRow>();
  return results ?? [];
}

function assemble(
  rows: StandardTxnRow[],
  sourceByTxn: Map<string, BucketMappingSource>,
  bucketName: string | null,
): BucketDrilldownResult {
  const transactions: BucketDrilldownTxn[] = [];
  let spentCents = 0;
  for (const t of rows) {
    const source = sourceByTxn.get(t.id);
    if (!source) continue;
    spentCents += t.amount_cents;
    transactions.push({
      id:               t.id,
      date:             t.date,
      merchantName:     t.merchant_name,
      name:             t.name,
      amountCents:      t.amount_cents,
      categoryId:       t.category_id,
      accountId:        t.account_id,
      notes:            t.notes,
      pending:          t.pending === 1,
      logoUrl:          t.merchant_logo_url,
      createdAt:        t.created_at,
      excludedFromRate: t.excluded_from_rate === 1,
      isManual:         t.is_manual === 1,
      source,
      ownerId:          t.user_id,
    });
  }
  return { bucketName, spentCents, transactions };
}

/** Zero-based: mapping JOIN-ed to ACTIVE categories (a mapping to a
 *  soft-deleted category reads as unmapped in the aggregate, so it must not
 *  appear here either). Name comes from the active category row. */
export async function listZeroBasedMonthTransactions(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
  categoryId: string,
): Promise<BucketDrilldownResult> {
  const scope = await getHouseholdReadScope(ownerId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const [nameRow, mappingRes, rows] = await Promise.all([
    env.DB_CORE
      .prepare(`SELECT name FROM zero_based_categories WHERE user_id = ? AND id = ? AND deleted_at IS NULL`)
      .bind(ownerId, categoryId)
      .first<{ name: string }>(),
    env.DB_CORE
      .prepare(
        `SELECT m.transaction_id, m.source
         FROM zero_based_transaction_mappings m
         JOIN zero_based_categories c ON c.id = m.category_id AND c.deleted_at IS NULL
         WHERE m.user_id IN (${ph}) AND m.category_id = ?`,
      )
      .bind(...scope.userIds, categoryId)
      .all<{ transaction_id: string; source: BucketMappingSource }>(),
    readStandardMonthSpendTxns(env, scope.userIds, monthStart),
  ]);
  if (!nameRow) return { bucketName: null, spentCents: 0, transactions: [] };
  const sourceByTxn = new Map((mappingRes.results ?? []).map((m) => [m.transaction_id, m.source]));
  return assemble(rows, sourceByTxn, nameRow.name);
}

/** Custom: bucket name from the client's SNAPSHOT (archived buckets still
 *  resolve — historical mappings stay labelled, matching the aggregate which
 *  does not JOIN active). */
export async function listCustomMonthTransactions(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
  bucketId: string,
): Promise<BucketDrilldownResult> {
  const scope = await getHouseholdReadScope(ownerId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const [setup, mappingRes, rows] = await Promise.all([
    dbGetCustomClientSetup(env.DB_CORE, ownerId),
    env.DB_CORE
      .prepare(
        `SELECT transaction_id, source
         FROM custom_method_mappings WHERE user_id IN (${ph}) AND bucket_id = ?`,
      )
      .bind(...scope.userIds, bucketId)
      .all<{ transaction_id: string; source: BucketMappingSource }>(),
    readStandardMonthSpendTxns(env, scope.userIds, monthStart),
  ]);
  const bucket = (setup?.snapshot.buckets ?? []).find((b) => b.id === bucketId);
  if (!bucket) return { bucketName: null, spentCents: 0, transactions: [] };
  const sourceByTxn = new Map((mappingRes.results ?? []).map((m) => [m.transaction_id, m.source]));
  return assemble(rows, sourceByTxn, bucket.name);
}

const FIFTY_THIRTY_TWENTY_LABELS: Record<FiftyThirtyTwentyBucket, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings",
};

/** 50/30/20: the bucket id is the enum key ('needs'|'wants'|'savings'); name
 *  is the static label. */
export async function listFiftyThirtyTwentyMonthTransactions(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
  bucket: string,
): Promise<BucketDrilldownResult> {
  if (!(FIFTY_THIRTY_TWENTY_BUCKETS as readonly string[]).includes(bucket)) {
    return { bucketName: null, spentCents: 0, transactions: [] };
  }
  const key = bucket as FiftyThirtyTwentyBucket;
  const scope = await getHouseholdReadScope(ownerId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const [mappingRes, rows] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT transaction_id, source
         FROM fifty_thirty_twenty_mappings WHERE user_id IN (${ph}) AND bucket = ?`,
      )
      .bind(...scope.userIds, key)
      .all<{ transaction_id: string; source: BucketMappingSource }>(),
    readStandardMonthSpendTxns(env, scope.userIds, monthStart),
  ]);
  const sourceByTxn = new Map((mappingRes.results ?? []).map((m) => [m.transaction_id, m.source]));
  return assemble(rows, sourceByTxn, FIFTY_THIRTY_TWENTY_LABELS[key]);
}
