/**
 * 50/30/20 method data layer — fifty_thirty_twenty_categories +
 * fifty_thirty_twenty_mappings (compound-core) and the per-bucket month-spend
 * aggregation against the ledger DBs.
 *
 * Cross-DB shape: category/mapping rows live in core; transaction amounts
 * live in the user's ledger DB. There is no cross-DB JOIN on D1, so spend
 * aggregation fetches both sides and joins in JS, mirroring
 * computeZeroBasedSpendForUsers.
 *
 * The categories here are EXAMPLE categories (AI mapping hints + optional
 * sub-category labels), not envelope budgets — the only targets are the three
 * bucket percentages in budget_setup.method_data. A mapping with a NULL
 * category_id still counts toward its bucket's actual.
 *
 * Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import {
  FIFTY_THIRTY_TWENTY_BUCKETS,
  type FiftyThirtyTwentyBucket,
} from "@/lib/budget-methods/types";

export type { FiftyThirtyTwentyBucket };

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for accompanying binds (mirrors lib/budget-methods/mapping.ts's
// IN_CHUNK; that constant isn't exported, so each call site keeps its own).
const MAPPING_ID_CHUNK = 90;

/** Onboarding screen-4 defaults, in display order per bucket. */
export const DEFAULT_BUCKET_CATEGORIES: Record<FiftyThirtyTwentyBucket, string[]> = {
  needs: [
    "Rent", "Mortgage", "Utilities", "Groceries", "Gas", "Insurance",
    "Minimum debt payments", "Health insurance",
  ],
  wants: [
    "Dining out", "Entertainment", "Subscriptions", "Hobbies", "Travel",
    "Clothing", "Gifts",
  ],
  savings: [
    "Emergency fund", "Retirement contribution", "Investment",
    "Extra debt payment", "Goal savings",
  ],
};

export interface FiftyThirtyTwentyCategoryRow {
  id: string;
  bucket: FiftyThirtyTwentyBucket;
  name: string;
  sortOrder: number;
}

export async function dbListFiftyThirtyTwentyCategories(
  db: D1Queryable,
  userId: string,
): Promise<FiftyThirtyTwentyCategoryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, bucket, name, sort_order
       FROM fifty_thirty_twenty_categories WHERE user_id = ?
       ORDER BY bucket ASC, sort_order ASC, name ASC`,
    )
    .bind(userId)
    .all<{ id: string; bucket: FiftyThirtyTwentyBucket; name: string; sort_order: number }>();
  return (results ?? []).map((r) => ({
    id:        r.id,
    bucket:    r.bucket,
    name:      r.name,
    sortOrder: r.sort_order,
  }));
}

/**
 * Clean replace of the user's 50/30/20 example categories in one D1 batch.
 * Mappings keep their bucket when a category disappears (category_id is
 * ON DELETE SET NULL), so a category-list edit never un-buckets spending.
 */
export async function dbReplaceFiftyThirtyTwentyCategories(
  db: D1Queryable,
  userId: string,
  categories: Array<{ bucket: FiftyThirtyTwentyBucket; name: string; sortOrder: number }>,
): Promise<void> {
  const stmts = [
    db.prepare(`DELETE FROM fifty_thirty_twenty_categories WHERE user_id = ?`).bind(userId),
    ...categories.map((c) =>
      db
        .prepare(
          `INSERT INTO fifty_thirty_twenty_categories (id, user_id, bucket, name, sort_order)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, c.bucket, c.name, c.sortOrder),
    ),
  ];
  await db.batch(stmts);
}

/** 'pfc' (migration 0141) — Plaid's own personal_finance_category classifier,
 *  applied via the static needs/wants map (pfc-mapping.ts) when Plaid's
 *  confidence_level is VERY_HIGH, skipping the AI call for that transaction. */
export type MappingSource = "manual" | "ai" | "rule" | "pfc";

/** Upsert a transaction→bucket mapping. A manual assign replaces any AI row
 *  (unique index on user_id+transaction_id). */
export async function dbUpsertBucketMapping(
  db: D1Queryable,
  userId: string,
  transactionId: string,
  bucket: FiftyThirtyTwentyBucket,
  categoryId: string | null,
  source: MappingSource,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO fifty_thirty_twenty_mappings (id, user_id, transaction_id, bucket, category_id, source)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, transaction_id) DO UPDATE SET
         bucket      = excluded.bucket,
         category_id = excluded.category_id,
         source      = excluded.source`,
    )
    .bind(crypto.randomUUID(), userId, transactionId, bucket, categoryId, source)
    .run();
}

/** Insert AI/rule mappings without clobbering existing manual ones. */
export async function dbInsertAiBucketMappings(
  db: D1Queryable,
  userId: string,
  mappings: Array<{ transactionId: string; bucket: FiftyThirtyTwentyBucket; categoryId: string | null }>,
  source: Exclude<MappingSource, "manual"> = "ai",
): Promise<void> {
  if (mappings.length === 0) return;
  await db.batch(
    mappings.map((m) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO fifty_thirty_twenty_mappings (id, user_id, transaction_id, bucket, category_id, source)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, m.transactionId, m.bucket, m.categoryId, source),
    ),
  );
}

export interface FiftyThirtyTwentyTxn {
  id: string;
  merchant: string;
  amountCents: number;
  date: string;
  /** Bucket when mapped, null when awaiting AI/manual review. */
  bucket: FiftyThirtyTwentyBucket | null;
  source: MappingSource | null;
  /** Plaid's own classification (migration 0140) — carried through so an
   *  unmapped row can take the pre-AI static-map pass in categorize.ts
   *  without a second query. Null on pre-0140 rows / manual entries. */
  pfcPrimary?: string | null;
  pfcDetailed?: string | null;
  pfcConfidence?: string | null;
}

export interface FiftyThirtyTwentyMonthSpend {
  /** bucket → cents spent this month (mapped transactions only). */
  spentByBucket: Record<FiftyThirtyTwentyBucket, number>;
  /** Current-month spend transactions, newest first, mapped or not. */
  transactions: FiftyThirtyTwentyTxn[];
  /** Subset of `transactions` with no bucket yet. */
  unmapped: FiftyThirtyTwentyTxn[];
}

export function emptyBucketSpend(): Record<FiftyThirtyTwentyBucket, number> {
  return { needs: 0, wants: 0, savings: 0 };
}

/**
 * Merge per-user FiftyThirtyTwentyMonthSpend results (over a household's
 * userIds) into one household total: per-bucket cents summed, transactions +
 * unmapped concatenated and re-sorted newest-first.
 */
export function mergeFiftyThirtyTwentySpend(
  spends: FiftyThirtyTwentyMonthSpend[],
): FiftyThirtyTwentyMonthSpend {
  const spentByBucket = emptyBucketSpend();
  const transactions: FiftyThirtyTwentyTxn[] = [];
  const unmapped: FiftyThirtyTwentyTxn[] = [];
  for (const s of spends) {
    for (const b of FIFTY_THIRTY_TWENTY_BUCKETS) spentByBucket[b] += s.spentByBucket[b];
    transactions.push(...s.transactions);
    unmapped.push(...s.unmapped);
  }
  const byDateDesc = (a: FiftyThirtyTwentyTxn, b: FiftyThirtyTwentyTxn) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
  transactions.sort(byDateDesc);
  unmapped.sort(byDateDesc);
  return { spentByBucket, transactions, unmapped };
}

/**
 * Household-merged 50/30/20 spend for one budget OWNER — resolves the owner's
 * household and sums both spouses' per-bucket spend. Convenience for
 * single-subject callers (coach client detail, AI summaries).
 */
export async function householdFiftyThirtyTwentySpend(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
): Promise<FiftyThirtyTwentyMonthSpend> {
  const scope = await getHouseholdReadScope(ownerId, env);
  return mergeFiftyThirtyTwentySpend([
    ...(await computeFiftyThirtyTwentySpendForUsers(scope.userIds, env, monthStart)).values(),
  ]);
}

/**
 * Current-month per-bucket spend for a set of 50/30/20 users. Spend rows are
 * cash-flow charges (amount_cents > 0, standard transfer exclusion).
 * Roster reads are cross-tenant: routed via the first user's ledger store,
 * same as lib/coach/roster.ts. Keep ids per call ≤ 10 (D1 bound-param limit).
 */
export async function computeFiftyThirtyTwentySpendForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
): Promise<Map<string, FiftyThirtyTwentyMonthSpend>> {
  const out = new Map<string, FiftyThirtyTwentyMonthSpend>();
  if (userIds.length === 0) return out;
  for (const uid of userIds) {
    out.set(uid, { spentByBucket: emptyBucketSpend(), transactions: [], unmapped: [] });
  }

  const ph = userIds.map(() => "?").join(",");
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  // Fetch the month's transactions FIRST (sequenced, not Promise.all'd with
  // the mapping read below): fifty_thirty_twenty_mappings has no date column,
  // so a mapping read unbounded by the month reads the users' ENTIRE lifetime
  // mapping history on every dashboard/roster view even though only ids
  // present in this month's transactions are ever consumed below. Trade: this
  // loses the read/read overlap the old Promise.all got for free, in exchange
  // for a bounded mapping read — mirrors the chunk pattern in
  // lib/budget-methods/mapping.ts:151-169 (resolveTransactionMappings).
  const { results: txnResults } = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT id, user_id, COALESCE(merchant_name, name) AS merchant, amount_cents, date,
              pfc_primary, pfc_detailed, pfc_confidence
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
       ORDER BY date DESC`,
    )
    .bind(...userIds, monthStart, ...cashExcl.binds)
    .all<{
      id: string; user_id: string; merchant: string | null; amount_cents: number; date: string;
      pfc_primary: string | null; pfc_detailed: string | null; pfc_confidence: string | null;
    }>();
  const txns = txnResults ?? [];

  const mappingByUserTxn = new Map<string, { bucket: FiftyThirtyTwentyBucket; source: MappingSource }>();
  if (txns.length > 0) {
    const txnIds = txns.map((t) => t.id);
    // D1 binds ≤100 params — chunk with headroom for the leading user_id list.
    const idChunk = Math.max(1, MAPPING_ID_CHUNK - userIds.length);
    for (let i = 0; i < txnIds.length; i += idChunk) {
      const idsSlice = txnIds.slice(i, i + idChunk);
      const idPh = idsSlice.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT user_id, transaction_id, bucket, source
           FROM fifty_thirty_twenty_mappings WHERE user_id IN (${ph}) AND transaction_id IN (${idPh})`,
        )
        .bind(...userIds, ...idsSlice)
        .all<{ user_id: string; transaction_id: string; bucket: FiftyThirtyTwentyBucket; source: MappingSource }>();
      for (const m of results ?? []) {
        if (!(FIFTY_THIRTY_TWENTY_BUCKETS as readonly string[]).includes(m.bucket)) continue;
        mappingByUserTxn.set(`${m.user_id}:${m.transaction_id}`, { bucket: m.bucket, source: m.source });
      }
    }
  }

  for (const t of txns) {
    const entry = out.get(t.user_id);
    if (!entry) continue;
    const mapping = mappingByUserTxn.get(`${t.user_id}:${t.id}`) ?? null;
    const txn: FiftyThirtyTwentyTxn = {
      id:          t.id,
      merchant:    t.merchant ?? "Unknown",
      amountCents: t.amount_cents,
      date:        t.date,
      bucket:      mapping?.bucket ?? null,
      source:      mapping?.source ?? null,
      pfcPrimary:    t.pfc_primary,
      pfcDetailed:   t.pfc_detailed,
      pfcConfidence: t.pfc_confidence,
    };
    entry.transactions.push(txn);
    if (mapping) {
      entry.spentByBucket[mapping.bucket] += t.amount_cents;
    } else {
      entry.unmapped.push(txn);
    }
  }
  return out;
}
