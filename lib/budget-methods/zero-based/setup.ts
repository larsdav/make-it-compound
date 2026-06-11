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
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";

export interface ZeroBasedCategoryRow {
  id: string;
  name: string;
  categoryGroup: string;
  monthlyBudgetCents: number;
  sortOrder: number;
}

export async function dbListZeroBasedCategories(
  db: D1Queryable,
  userId: string,
): Promise<ZeroBasedCategoryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, category_group, monthly_budget_cents, sort_order
       FROM zero_based_categories WHERE user_id = ?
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
 * Clean replace of the user's zero-based categories in one D1 batch.
 * NOTE: mappings cascade-delete with their category — this is only called
 * from the (pre-completion) onboarding flow and force_reset, where dropping
 * mappings is the intended outcome. Mid-month category edits will need a
 * diff-based update instead (deferred with the reassign feature).
 */
export async function dbReplaceZeroBasedCategories(
  db: D1Queryable,
  userId: string,
  categories: Array<{ name: string; categoryGroup: string; monthlyBudgetCents: number; sortOrder: number }>,
): Promise<number> {
  const stmts = [
    db.prepare(`DELETE FROM zero_based_categories WHERE user_id = ?`).bind(userId),
    ...categories.map((c) =>
      db
        .prepare(
          `INSERT INTO zero_based_categories (id, user_id, name, category_group, monthly_budget_cents, sort_order)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, c.name, c.categoryGroup, c.monthlyBudgetCents, c.sortOrder),
    ),
  ];
  await db.batch(stmts);
  return categories.reduce((sum, c) => sum + c.monthlyBudgetCents, 0);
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

/** Insert AI mappings without clobbering existing manual ones. */
export async function dbInsertAiMappings(
  db: D1Queryable,
  userId: string,
  mappings: Array<{ transactionId: string; categoryId: string }>,
): Promise<void> {
  if (mappings.length === 0) return;
  await db.batch(
    mappings.map((m) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO zero_based_transaction_mappings (id, user_id, transaction_id, category_id, source)
           VALUES (?, ?, ?, ?, 'ai')`,
        )
        .bind(crypto.randomUUID(), userId, m.transactionId, m.categoryId),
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
 * Current-month per-category spend for a set of zero-based users. Spend rows
 * are cash-flow charges (amount_cents > 0, standard transfer exclusion).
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
  const cashExcl = transferExclusionClause(excludedCatIds);

  const [txns, mappings] = await Promise.all([
    ledgerForUser(userIds[0]!, env)
      .prepare(
        `SELECT id, user_id, COALESCE(merchant_name, name) AS merchant, amount_cents, date
         FROM transactions
         WHERE user_id IN (${ph}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
         ORDER BY date DESC`,
      )
      .bind(...userIds, monthStart, ...cashExcl.binds)
      .all<{ id: string; user_id: string; merchant: string | null; amount_cents: number; date: string }>(),
    env.DB_CORE
      .prepare(
        `SELECT user_id, transaction_id, category_id, source
         FROM zero_based_transaction_mappings WHERE user_id IN (${ph})`,
      )
      .bind(...userIds)
      .all<{ user_id: string; transaction_id: string; category_id: string; source: MappingSource }>(),
  ]);

  const mappingByUserTxn = new Map<string, { categoryId: string; source: MappingSource }>();
  for (const m of mappings.results ?? []) {
    mappingByUserTxn.set(`${m.user_id}:${m.transaction_id}`, { categoryId: m.category_id, source: m.source });
  }

  for (const t of txns.results ?? []) {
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
