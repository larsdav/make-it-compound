/**
 * Shared SQL helpers for transaction mutations.
 *
 * Accepts any D1Queryable (D1Database or D1DatabaseSession). The complex
 * rule-creation + back-apply logic lives in the Server Action only — mobile
 * uses the same rules at sync time (not in real time during a PATCH). Both
 * the Server Action and the REST mirror call these helpers for the core
 * transaction row updates.
 *
 * NOTE (2026-07-01): the single-row helpers that used to live here
 * (dbUpdateTransactionCategory / dbUpdateTransactionNote /
 * dbCreateTransaction / dbDeleteTransaction /
 * dbSetTransactionExcludedFromRate) were DELETED — they had no production
 * callers (the Server Actions and the /api/transactions routes inline their
 * SQL with household-scoped WHERE clauses), and their bare `user_id = ?`
 * scoping made them a household-regression trap for anyone who wired them
 * up later. If a shared single-row helper is needed again, build it with an
 * explicit scope clause parameter like the bulk helpers below.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Insert a manual transaction (pending = 0, is_manual = 1). Returns the
 * generated UUID. Single writer for both the web Server Action and the REST
 * mirror — `merchant_name` is stored as the entered name, matching both. The
 * caller owns validation, category resolution, cache invalidation, and audit.
 */
export async function dbCreateManualTransaction(
  db: D1Queryable,
  data: {
    userId: string;
    date: string;
    name: string;
    amountCents: number;
    categoryId: string | null;
    accountId: string;
    notes: string | null;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO transactions
         (id, user_id, date, name, merchant_name, amount_cents,
          category_id, account_id, notes, pending, is_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
    )
    .bind(
      id,
      data.userId,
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
 * Edit the CORE fields of a manual transaction (name / date / amount) —
 * the single write path for both the web Server Action and the REST PATCH
 * (2026-07-15), so the two surfaces can't drift.
 *
 * Deliberately OWNER-only (`user_id = ?`, mirroring DELETE) — unlike
 * category/note/one-off metadata, which is household-editable, the core
 * facts of a manual entry belong to whoever typed them. The bare user_id
 * scope here is BY DESIGN, not the household-regression trap the file
 * header warns about. Plaid-synced rows are immutable: `is_manual = 1`
 * sits in the WHERE, so a forged id never edits a synced row.
 *
 * Guards:
 *   • `has_splits` — amount edits are refused while a split exists (the
 *     split rows would no longer sum to the parent); unsplit first.
 *   • Flipping to income (negative) clears `excluded_from_rate` — the
 *     one-off flag is expense-only (spec: transactions-and-categorization).
 *   • `merchant_name` tracks `name`, matching dbCreateManualTransaction.
 *
 * Caller owns validation (zod), sign resolution (income → negative),
 * cache invalidation, and audit.
 */
export async function dbUpdateManualTransactionFields(
  core: D1Queryable,
  ledger: D1Queryable,
  args: {
    userId: string;
    transactionId: string;
    name?: string;
    date?: string;
    /** SIGNED cents (positive = expense, negative = income). */
    amountCents?: number;
  },
): Promise<{ ok: true } | { error: "not_found" | "has_splits" }> {
  const { userId, transactionId, name, date, amountCents } = args;

  if (amountCents !== undefined) {
    const split = await core
      .prepare(`SELECT 1 AS hit FROM transaction_splits WHERE transaction_id = ? LIMIT 1`)
      .bind(transactionId)
      .first<{ hit: number }>();
    if (split) return { error: "has_splits" };
  }

  const sets: string[] = [];
  const binds: unknown[] = [];
  if (name !== undefined) {
    sets.push("name = ?", "merchant_name = ?");
    binds.push(name, name);
  }
  if (date !== undefined) {
    sets.push("date = ?");
    binds.push(date);
  }
  if (amountCents !== undefined) {
    sets.push("amount_cents = ?");
    binds.push(amountCents);
    if (amountCents < 0) sets.push("excluded_from_rate = 0");
  }
  if (sets.length === 0) return { ok: true };
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  const res = await ledger
    .prepare(
      `UPDATE transactions SET ${sets.join(", ")}
       WHERE id = ? AND user_id = ? AND is_manual = 1`,
    )
    .bind(...binds, transactionId, userId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return { error: "not_found" };
  return { ok: true };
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
  // D1's real per-statement bound-parameter cap is ~100 (not SQLite's
  // generic ~999). Non-id binds here: categoryId is bound three times (the
  // SET plus two CASE guards) plus the caller's scope binds (household
  // user_id list) — chunk the id list to leave headroom, then run every
  // chunk in a single batch() round trip.
  const chunkSize = 90 - 3 - scopeBinds.length;
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    statements.push(
      db
        .prepare(
          `UPDATE transactions SET category_id = ?,
             ai_confidence   = CASE WHEN ? IS NOT NULL THEN 'high' ELSE ai_confidence END,
             category_source = CASE WHEN ? IS NOT NULL THEN 'user' ELSE category_source END
           WHERE id IN (${placeholders}) AND ${whereClause}`,
        )
        .bind(categoryId, categoryId, categoryId, ...chunk, ...scopeBinds),
    );
  }
  await db.batch(statements);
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
  // D1's real per-statement bound-parameter cap is ~100. One non-id bind
  // (userId) — chunk the id list to leave headroom, then run every chunk in
  // a single batch() round trip.
  const chunkSize = 90 - 1;
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    statements.push(
      db
        .prepare(
          `DELETE FROM transactions
           WHERE id IN (${placeholders}) AND user_id = ? AND is_manual = 1`,
        )
        .bind(...chunk, userId),
    );
  }
  await db.batch(statements);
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
  // D1's real per-statement bound-parameter cap is ~100. One non-id bind
  // (the excluded flag) plus the caller's scope binds — chunk the id list,
  // run every chunk in a single batch() round trip, and sum meta.changes
  // across the results so the returned count still reflects every row
  // touched (not just the last chunk's).
  const chunkSize = 90 - 1 - scopeBinds.length;
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    statements.push(
      db
        .prepare(
          `UPDATE transactions SET excluded_from_rate = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id IN (${placeholders}) AND ${whereClause} AND amount_cents > 0`,
        )
        .bind(excluded ? 1 : 0, ...chunk, ...scopeBinds),
    );
  }
  const results = await db.batch(statements);
  return results.reduce((sum, r) => sum + (r.meta?.changes ?? 0), 0);
}
