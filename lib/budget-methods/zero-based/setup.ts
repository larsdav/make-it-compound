/**
 * Zero-based method data layer — zero_based_categories +
 * zero_based_transaction_mappings (compound-core) and the month-spend
 * aggregation against the ledger DBs.
 *
 * Cross-DB shape: category/mapping rows live in core; transaction amounts
 * live in the user's ledger DB. There is no cross-DB JOIN on D1, so spend
 * aggregation fetches both sides and joins in JS, mirroring
 * computeMonthActualsForUsers in lib/budget-methods/setup.ts.
 *
 * Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause, budgetSpendExclusionClause } from "@/lib/categories/system";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { planStructureReconcile, pruneOrphanMappingTargetsStmts } from "@/lib/budget-methods/structure-reconcile";

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for accompanying binds (mirrors lib/budget-methods/mapping.ts's
// IN_CHUNK; that constant isn't exported, so each call site keeps its own).
const MAPPING_ID_CHUNK = 90;

export interface ZeroBasedCategoryRow {
  id: string;
  name: string;
  categoryGroup: string;
  monthlyBudgetCents: number;
  sortOrder: number;
}

/** ACTIVE categories only — soft-deleted rows (Gap 13 settings editor) are
 *  excluded everywhere a category list is shown or summed. */
export async function dbListZeroBasedCategories(
  db: D1Queryable,
  userId: string,
): Promise<ZeroBasedCategoryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, category_group, monthly_budget_cents, sort_order
       FROM zero_based_categories WHERE user_id = ? AND deleted_at IS NULL
       ORDER BY sort_order ASC, name ASC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; category_group: string; monthly_budget_cents: number; sort_order: number }>();
  return (results ?? []).map((r) => ({
    id:                 r.id,
    name:               r.name,
    categoryGroup:      r.category_group,
    monthlyBudgetCents: r.monthly_budget_cents,
    sortOrder:          r.sort_order,
  }));
}

/**
 * Reconciling replace of the user's zero-based categories in one D1 batch —
 * onboarding flow + force_reset (pre-completion). An incoming category whose
 * NAME matches an existing one REUSES that category's id (and un-soft-deletes
 * it), so its transaction mappings (which cascade-delete with the category),
 * mapping rules, and category links stay bound — transactions "stick" when a
 * user leaves the method and returns (a blind delete+re-insert regenerated
 * category ids and orphaned every learned rule/link: the 2026-06-22 envelope
 * incident, same shape here). Only categories dropped by name are deleted
 * (mappings cascade; dangling rules/links pruned). A brand-new user has no
 * existing rows, so this degenerates to a plain insert.
 *
 * Mid-month category edits will need a diff-based update instead (deferred
 * with the reassign feature).
 */
export async function dbReplaceZeroBasedCategories(
  db: D1Queryable,
  userId: string,
  categories: Array<{ name: string; categoryGroup: string; monthlyBudgetCents: number; sortOrder: number }>,
): Promise<number> {
  // Existing categories incl. soft-deleted, so a returning user's same-named
  // categories reuse their ids rather than minting fresh ones.
  const { results: existing } = await db
    .prepare(`SELECT id, name, deleted_at FROM zero_based_categories WHERE user_id = ?`)
    .bind(userId)
    .all<{ id: string; name: string; deleted_at: string | null }>();

  const plan = planStructureReconcile(
    (existing ?? []).map((r) => ({ id: r.id, name: r.name, deletedAt: r.deleted_at })),
    categories.map((c) => c.name),
    () => crypto.randomUUID(),
  );
  const keptIds = plan.assignedIds;
  const reused = new Set(plan.reusedIds);

  const stmts = categories.map((c, i) => {
    const id = keptIds[i]!; // one assigned id per incoming category, same order
    return reused.has(id)
      ? db
          .prepare(
            `UPDATE zero_based_categories
             SET name = ?, category_group = ?, monthly_budget_cents = ?, sort_order = ?,
                 deleted_at = NULL
             WHERE id = ? AND user_id = ?`,
          )
          .bind(c.name, c.categoryGroup, c.monthlyBudgetCents, c.sortOrder, id, userId)
      : db
          .prepare(
            `INSERT INTO zero_based_categories (id, user_id, name, category_group, monthly_budget_cents, sort_order)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, userId, c.name, c.categoryGroup, c.monthlyBudgetCents, c.sortOrder);
  });

  // Remove dropped categories (their mappings cascade) and prune the
  // now-dangling rules/links so an orphan can never silently linger.
  const ph = keptIds.map(() => "?").join(",");
  const notInId = keptIds.length ? ` AND id NOT IN (${ph})` : "";
  stmts.push(
    db.prepare(`DELETE FROM zero_based_transaction_mappings WHERE user_id = ?${keptIds.length ? ` AND category_id NOT IN (${ph})` : ""}`).bind(userId, ...keptIds),
    db.prepare(`DELETE FROM zero_based_categories WHERE user_id = ?${notInId}`).bind(userId, ...keptIds),
    ...pruneOrphanMappingTargetsStmts(db, userId, "zero_based", keptIds),
  );

  await db.batch(stmts);
  return categories.reduce((sum, c) => sum + c.monthlyBudgetCents, 0);
}

// ── Gap 13: post-setup category CRUD (inline on /app/budget) ────────────────
// Unlike the onboarding clean-replace above, these operate on individual rows
// so existing transaction mappings survive an edit. Deletes are SOFT — see
// migration 0094; mappings keep their category_id and the spend aggregation
// treats them as unmapped once the category is deleted.

export async function dbInsertZeroBasedCategory(
  db: D1Queryable,
  userId: string,
  category: { name: string; categoryGroup: string; monthlyBudgetCents: number; sortOrder: number },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO zero_based_categories (id, user_id, name, category_group, monthly_budget_cents, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, category.name, category.categoryGroup, category.monthlyBudgetCents, category.sortOrder)
    .run();
  return id;
}

/** Partial update of one ACTIVE category. Returns false when the row doesn't
 *  exist, belongs to someone else, or is soft-deleted. */
export async function dbUpdateZeroBasedCategory(
  db: D1Queryable,
  userId: string,
  categoryId: string,
  patch: { name?: string; categoryGroup?: string; monthlyBudgetCents?: number; sortOrder?: number },
): Promise<boolean> {
  const sets: string[] = [];
  const binds: (string | number)[] = [];
  if (patch.name !== undefined)               { sets.push("name = ?");                 binds.push(patch.name); }
  if (patch.categoryGroup !== undefined)      { sets.push("category_group = ?");       binds.push(patch.categoryGroup); }
  if (patch.monthlyBudgetCents !== undefined) { sets.push("monthly_budget_cents = ?"); binds.push(patch.monthlyBudgetCents); }
  if (patch.sortOrder !== undefined)          { sets.push("sort_order = ?");           binds.push(patch.sortOrder); }
  if (sets.length === 0) return false;
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  const result = await db
    .prepare(
      `UPDATE zero_based_categories SET ${sets.join(", ")}
       WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    )
    .bind(...binds, userId, categoryId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Soft delete — mappings are deliberately left in place. Returns false when
 *  the row doesn't exist for this user or is already deleted. */
export async function dbSoftDeleteZeroBasedCategory(
  db: D1Queryable,
  userId: string,
  categoryId: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE zero_based_categories
       SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
    )
    .bind(userId, categoryId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Recompute method_data's fast-lookup rollup (category_count +
 *  income_assigned_cents) from the ACTIVE category rows after any Gap 13
 *  edit, so coach roster reads stay accurate. */
export async function refreshZeroBasedRollup(
  db: D1Queryable,
  userId: string,
): Promise<{ categoryCount: number; incomeAssignedCents: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(monthly_budget_cents), 0) AS assigned
       FROM zero_based_categories WHERE user_id = ? AND deleted_at IS NULL`,
    )
    .bind(userId)
    .first<{ n: number; assigned: number }>();
  const rollup = { categoryCount: row?.n ?? 0, incomeAssignedCents: row?.assigned ?? 0 };
  await dbUpsertBudgetSetup(db, userId, {
    budgetMethod: "zero_based",
    methodData: {
      category_count:        rollup.categoryCount,
      income_assigned_cents: rollup.incomeAssignedCents,
    },
  });
  return rollup;
}

/** Transaction ids mapped to a category AND dated in the current calendar
 *  month — the Gap 13 deletion flow's "what happens to these?" set. Mappings
 *  live in core, dates in the ledger; intersect in JS (no cross-DB JOIN).
 *
 *  Reads this month's ledger transaction ids FIRST, then bounds the mapping
 *  read to just those — reversed from fetching the category's ENTIRE
 *  lifetime mapping history and date-filtering the ledger side after (a
 *  long-lived category can carry years of mappings, even though only
 *  this-month rows are ever consumed by the delete-with-remap flow this
 *  feeds). Bounded by the user's month of transactions instead, which is a
 *  small, fixed-size set regardless of the category's age. */
export async function listCurrentMonthMappedTxnIds(
  env: CompoundEnv,
  userId: string,
  categoryId: string,
  monthStart: string,
): Promise<string[]> {
  const ledger = ledgerForUser(userId, env);
  const { results: monthTxnRows } = await ledger
    .prepare(`SELECT id FROM transactions WHERE user_id = ? AND date >= ?`)
    .bind(userId, monthStart)
    .all<{ id: string }>();
  const monthTxnIds = (monthTxnRows ?? []).map((r) => r.id);
  if (monthTxnIds.length === 0) return [];

  const out: string[] = [];
  // Chunk at 90 ids to stay under D1's 100-bound-param limit.
  for (let i = 0; i < monthTxnIds.length; i += 90) {
    const idsSlice = monthTxnIds.slice(i, i + 90);
    const ph = idsSlice.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT transaction_id FROM zero_based_transaction_mappings
         WHERE user_id = ? AND category_id = ? AND transaction_id IN (${ph})`,
      )
      .bind(userId, categoryId, ...idsSlice)
      .all<{ transaction_id: string }>();
    for (const r of results ?? []) out.push(r.transaction_id);
  }
  return out;
}

/** Re-point a set of mappings at another category (Gap 13 delete-with-remap).
 *  Returns the number of mapping rows updated. */
export async function dbRemapMappings(
  db: D1Queryable,
  userId: string,
  transactionIds: string[],
  toCategoryId: string,
): Promise<number> {
  let updated = 0;
  for (let i = 0; i < transactionIds.length; i += 90) {
    const chunk = transactionIds.slice(i, i + 90);
    const ph = chunk.map(() => "?").join(",");
    const result = await db
      .prepare(
        `UPDATE zero_based_transaction_mappings SET category_id = ?
         WHERE user_id = ? AND transaction_id IN (${ph})`,
      )
      .bind(toCategoryId, userId, ...chunk)
      .run();
    updated += result.meta?.changes ?? 0;
  }
  return updated;
}

export type MappingSource = "manual" | "ai" | "rule";

/** Upsert a transaction→category mapping. A manual assign replaces any AI row
 *  (unique index on user_id+transaction_id). */
export async function dbUpsertMapping(
  db: D1Queryable,
  userId: string,
  transactionId: string,
  categoryId: string,
  source: MappingSource,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO zero_based_transaction_mappings (id, user_id, transaction_id, category_id, source)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, transaction_id) DO UPDATE SET
         category_id = excluded.category_id,
         source      = excluded.source`,
    )
    .bind(crypto.randomUUID(), userId, transactionId, categoryId, source)
    .run();
}

/** Insert AI/rule mappings without clobbering existing manual ones. */
export async function dbInsertAiMappings(
  db: D1Queryable,
  userId: string,
  mappings: Array<{ transactionId: string; categoryId: string }>,
  source: Exclude<MappingSource, "manual"> = "ai",
): Promise<void> {
  if (mappings.length === 0) return;
  await db.batch(
    mappings.map((m) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO zero_based_transaction_mappings (id, user_id, transaction_id, category_id, source)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, m.transactionId, m.categoryId, source),
    ),
  );
}

export interface ZeroBasedTxnLite {
  id: string;
  merchant: string;
  amountCents: number;
  date: string;
}

export interface ZeroBasedMonthSpend {
  /** category_id → cents spent this month (mapped transactions only). */
  spentByCategory: Map<string, number>;
  /** Current-month spend transactions with no mapping yet. */
  unmapped: ZeroBasedTxnLite[];
  /** transaction_id → mapping source, for "AI-categorized" flags. */
  sourceByTxn: Map<string, MappingSource>;
}

/**
 * Merge per-user ZeroBasedMonthSpend results (computeZeroBasedSpendForUsers
 * over a household's userIds) into one household total: spend summed per
 * category_id, unmapped concatenated (newest first), sources unioned. Buckets
 * are owner-owned, so a partner's mappings reference the owner's category ids
 * and sum cleanly into the same bucket.
 */
export function mergeZeroBasedSpend(spends: ZeroBasedMonthSpend[]): ZeroBasedMonthSpend {
  const spentByCategory = new Map<string, number>();
  const unmapped: ZeroBasedTxnLite[] = [];
  const sourceByTxn = new Map<string, MappingSource>();
  for (const s of spends) {
    for (const [catId, cents] of s.spentByCategory) {
      spentByCategory.set(catId, (spentByCategory.get(catId) ?? 0) + cents);
    }
    unmapped.push(...s.unmapped);
    for (const [txnId, src] of s.sourceByTxn) sourceByTxn.set(txnId, src);
  }
  unmapped.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { spentByCategory, unmapped, sourceByTxn };
}

/**
 * Household-merged zero-based spend for one budget OWNER — resolves the owner's
 * household and sums both spouses' spend into the owner's buckets. Convenience
 * for single-subject callers (coach client detail, AI summaries) so they don't
 * repeat the scope-resolve + merge dance. Solo owners → just their own spend.
 */
export async function householdZeroBasedSpend(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
): Promise<ZeroBasedMonthSpend> {
  const scope = await getHouseholdReadScope(ownerId, env);
  return mergeZeroBasedSpend([
    ...(await computeZeroBasedSpendForUsers(scope.userIds, env, monthStart)).values(),
  ]);
}

/**
 * Current-month per-category spend for a set of zero-based users. Spend rows
 * are cash-flow charges (amount_cents > 0, standard budget exclusions —
 * transfers + user-flagged one-offs).
 * Roster reads are cross-tenant: routed via the first user's ledger store,
 * same as lib/coach/roster.ts. Keep ids per call ≤ 10 (D1 bound-param limit).
 */
export async function computeZeroBasedSpendForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
): Promise<Map<string, ZeroBasedMonthSpend>> {
  const out = new Map<string, ZeroBasedMonthSpend>();
  if (userIds.length === 0) return out;
  for (const uid of userIds) {
    out.set(uid, { spentByCategory: new Map(), unmapped: [], sourceByTxn: new Map() });
  }

  const ph = userIds.map(() => "?").join(",");
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  // Fetch the month's transactions FIRST (sequenced, not Promise.all'd with
  // the mapping read below): zero_based_transaction_mappings has no date
  // column, so a mapping read unbounded by the month reads the users' ENTIRE
  // lifetime mapping history on every dashboard/roster view even though only
  // ids present in this month's transactions are ever consumed below. Trade:
  // this loses the read/read overlap the old Promise.all got for free, in
  // exchange for a bounded mapping read — mirrors the chunk pattern in
  // lib/budget-methods/mapping.ts:151-169 (resolveTransactionMappings).
  const { results: txnResults } = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT id, user_id, COALESCE(merchant_name, name) AS merchant, amount_cents, date
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
       ORDER BY date DESC`,
    )
    .bind(...userIds, monthStart, ...cashExcl.binds)
    .all<{ id: string; user_id: string; merchant: string | null; amount_cents: number; date: string }>();
  const txns = txnResults ?? [];

  const mappingByUserTxn = new Map<string, { categoryId: string; source: MappingSource }>();
  if (txns.length > 0) {
    const txnIds = txns.map((t) => t.id);
    // D1 binds ≤100 params — chunk with headroom for the leading user_id list.
    const idChunk = Math.max(1, MAPPING_ID_CHUNK - userIds.length);
    for (let i = 0; i < txnIds.length; i += idChunk) {
      const idsSlice = txnIds.slice(i, i + idChunk);
      const idPh = idsSlice.map(() => "?").join(",");
      const { results } = await env.DB_CORE
        .prepare(
          // JOIN against ACTIVE categories only — a transaction mapped to a
          // soft-deleted category (Gap 13 "leave as uncategorized") reads as
          // unmapped, so it surfaces in the needs-review list instead of
          // silently vanishing from the dashboard.
          `SELECT m.user_id, m.transaction_id, m.category_id, m.source
           FROM zero_based_transaction_mappings m
           JOIN zero_based_categories c ON c.id = m.category_id AND c.deleted_at IS NULL
           WHERE m.user_id IN (${ph}) AND m.transaction_id IN (${idPh})`,
        )
        .bind(...userIds, ...idsSlice)
        .all<{ user_id: string; transaction_id: string; category_id: string; source: MappingSource }>();
      for (const m of results ?? []) {
        mappingByUserTxn.set(`${m.user_id}:${m.transaction_id}`, { categoryId: m.category_id, source: m.source });
      }
    }
  }

  for (const t of txns) {
    const entry = out.get(t.user_id);
    if (!entry) continue;
    const mapping = mappingByUserTxn.get(`${t.user_id}:${t.id}`);
    if (mapping) {
      entry.spentByCategory.set(
        mapping.categoryId,
        (entry.spentByCategory.get(mapping.categoryId) ?? 0) + t.amount_cents,
      );
      entry.sourceByTxn.set(t.id, mapping.source);
    } else {
      entry.unmapped.push({
        id:          t.id,
        merchant:    t.merchant ?? "Unknown",
        amountCents: t.amount_cents,
        date:        t.date,
      });
    }
  }
  return out;
}

/** Current-month income received (cash-flow inflows, transfers excluded) —
 *  feeds the dashboard's income progress ring. */
export async function computeIncomeReceivedForUser(
  userId: string,
  env: CompoundEnv,
  monthStart: string,
): Promise<number> {
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers([userId], env);
  const cashExcl = transferExclusionClause(excludedCatIds);
  const row = await ledgerForUser(userId, env)
    .prepare(
      `SELECT COALESCE(SUM(-amount_cents), 0) AS received
       FROM transactions
       WHERE user_id = ? AND date >= ? AND amount_cents < 0${cashExcl.sql}`,
    )
    .bind(userId, monthStart, ...cashExcl.binds)
    .first<{ received: number }>();
  return row?.received ?? 0;
}

/** Household variant of computeIncomeReceivedForUser: current-month income
 *  received summed across every `userIds` member (both spouses' inflows), with
 *  household transfer/reward exclusion. Used by the household-aware dashboard
 *  income ring. */
export async function computeIncomeReceivedForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
): Promise<number> {
  if (userIds.length === 0) return 0;
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = transferExclusionClause(excludedCatIds);
  const ph = userIds.map(() => "?").join(",");
  const row = await ledgerForUser(userIds[0]!, env)
    .prepare(
      `SELECT COALESCE(SUM(-amount_cents), 0) AS received
       FROM transactions
       WHERE user_id IN (${ph}) AND date >= ? AND amount_cents < 0${cashExcl.sql}`,
    )
    .bind(...userIds, monthStart, ...cashExcl.binds)
    .first<{ received: number }>();
  return row?.received ?? 0;
}
