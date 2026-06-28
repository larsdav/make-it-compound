/**
 * Shared SQL helpers for transaction mutations.
 *
 * Accepts any D1Queryable (D1Database or D1DatabaseSession). The complex
 * rule-creation + back-apply logic lives in the Server Action only — mobile
 * uses the same rules at sync time (not in real time during a PATCH). Both
 * the Server Action and the REST mirror call these helpers for the core
 * transaction row updates.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Update a transaction's category. Bumps confidence to 'high' and stamps
 * category_source='user' when a real category is assigned.
 * Returns the number of rows changed.
 */
export async function dbUpdateTransactionCategory(
  db: D1Queryable,
  userId: string,
  id: string,
  categoryId: string | null,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE transactions SET category_id = ?,
         ai_confidence   = CASE WHEN ? IS NOT NULL THEN 'high' ELSE ai_confidence END,
         category_source = CASE WHEN ? IS NOT NULL THEN 'user' ELSE category_source END,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(categoryId, categoryId, categoryId, id, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Update a transaction's notes field.
 * Returns the number of rows changed.
 */
export async function dbUpdateTransactionNote(
  db: D1Queryable,
  userId: string,
  id: string,
  notes: string,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE transactions SET notes = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(notes || null, id, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Insert a new manual transaction. Returns the generated UUID.
 * `amountCents` must already be signed (negative for income per convention).
 */
export async function dbCreateTransaction(
  db: D1Queryable,
  userId: string,
  data: {
    id?: string;
    date: string;
    name: string;
    amountCents: number;
    categoryId: string | null;
    accountId: string;
    notes: string | null;
  },
): Promise<string> {
  const id = data.id ?? crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO transactions
         (id, user_id, date, name, merchant_name, amount_cents,
          category_id, account_id, notes, pending, is_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
    )
    .bind(
      id,
      userId,
      data.date,
      data.name,
      data.name,
      data.amountCents,
      data.categoryId,
      data.accountId,
      data.notes,
    )
    .run();
  return id;
}

/**
 * Delete a manual transaction (is_manual = 1 guard prevents deleting Plaid rows).
 * Returns the number of rows changed.
 */
export async function dbDeleteTransaction(
  db: D1Queryable,
  userId: string,
  id: string,
): Promise<number> {
  const res = await db
    .prepare(
      "DELETE FROM transactions WHERE id = ? AND user_id = ? AND is_manual = 1",
    )
    .bind(id, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Bulk-categorize a set of transactions (by ID list).
 * Scoped to a WHERE clause so household members can categorize each other's rows.
 *
 * @param whereClause  SQL fragment for the user/household scope (e.g. "user_id = ?")
 * @param scopeBinds   Bind values for whereClause
 */
export async function dbBulkCategorize(
  db: D1Queryable,
  userId: string,
  ids: string[],
  categoryId: string | null,
  whereClause: string,
  scopeBinds: unknown[],
): Promise<void> {
  // An empty id list would render `id IN ()` — a SQLite syntax error. Callers
  // currently guard via zod `.min(1)`, but harden here so the helper is safe
  // to call directly with any list.
  if (ids.length === 0) return;
  const placeholders = ids.map(() => "?").join(",");
  await db
    .prepare(
      `UPDATE transactions SET category_id = ?,
         ai_confidence   = CASE WHEN ? IS NOT NULL THEN 'high' ELSE ai_confidence END,
         category_source = CASE WHEN ? IS NOT NULL THEN 'user' ELSE category_source END
       WHERE id IN (${placeholders}) AND ${whereClause}`,
    )
    .bind(categoryId, categoryId, categoryId, ...ids, ...scopeBinds)
    .run();
}

/**
 * Bulk-delete manual transactions (is_manual = 1 guard).
 * Owner-scoped only (no household expansion — matches the Server Action).
 */
export async function dbBulkDelete(
  db: D1Queryable,
  userId: string,
  ids: string[],
): Promise<void> {
  // Empty list → `id IN ()` is a SQLite syntax error. Guard for direct callers.
  if (ids.length === 0) return;
  const placeholders = ids.map(() => "?").join(",");
  await db
    .prepare(
      `DELETE FROM transactions
       WHERE id IN (${placeholders}) AND user_id = ? AND is_manual = 1`,
    )
    .bind(...ids, userId)
    .run();
}

/**
 * Set or clear the `excluded_from_rate` flag on a single transaction.
 * Returns the number of rows changed.
 */
export async function dbSetTransactionExcludedFromRate(
  db: D1Queryable,
  userId: string,
  id: string,
  excluded: boolean,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE transactions SET excluded_from_rate = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(excluded ? 1 : 0, id, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Bulk set/clear `excluded_from_rate` (the "mark as one-off" flag) across many
 * transactions. Scoped via a WHERE clause so a household member can mark a
 * sibling's rows (one-off is shared budget metadata) — pass `"user_id = ?"`
 * for owner-only or `householdScopeSql(...)` for household-wide. Only touches
 * spend rows (`amount_cents > 0`) — income rows are never a budget one-off.
 * Shared by the `bulkSetExcludedFromRate` Server Action and the
 * /api/transactions/bulk `exclude` op. Returns rows changed.
 *
 * @param whereClause  SQL fragment for the user/household scope (e.g. "user_id = ?")
 * @param scopeBinds   Bind values for whereClause
 */
export async function dbBulkSetExcludedFromRate(
  db: D1Queryable,
  userId: string,
  ids: string[],
  excluded: boolean,
  whereClause: string,
  scopeBinds: unknown[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => "?").join(",");
  const res = await db
    .prepare(
      `UPDATE transactions SET excluded_from_rate = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id IN (${placeholders}) AND ${whereClause} AND amount_cents > 0`,
    )
    .bind(excluded ? 1 : 0, ...ids, ...scopeBinds)
    .run();
  return res.meta?.changes ?? 0;
}
