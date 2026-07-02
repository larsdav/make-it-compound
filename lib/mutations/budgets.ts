/**
 * Shared SQL helpers for budget mutations.
 *
 * Accepts any D1Queryable (D1Database or D1DatabaseSession). Validation,
 * revalidatePath, and audit calls stay in the caller.
 * For household-aware upserts the caller should use the Server Action's full dedup path;
 * the simple ON CONFLICT upsert here is correct for solo users and the mobile REST path.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Simple upsert for a single budget row.
 * Uses ON CONFLICT(user_id, category_id, month) — correct for solo users and
 * the simple API path. Household-merge dedup is handled by the Server Action caller.
 */
export async function dbUpsertBudget(
  db: D1Queryable,
  userId: string,
  item: { categoryId: string; month: string; amountCents: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, category_id, month) DO UPDATE SET
         amount_cents = excluded.amount_cents,
         updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), userId, item.categoryId, item.month, item.amountCents)
    .run();
}

/**
 * Household-aware batch upsert for multiple budget rows. THE single writer for
 * both the web Server Action and the REST/mobile mirror — previously the
 * household dedup lived only in the action's inline loop while the REST route
 * inlined a household-UNAWARE `ON CONFLICT(user_id, …)` batch, so a partner
 * saving from mobile created shadow `household_id IS NULL` rows that never
 * merged into the one shared household budget.
 *
 * Solo users take the simple ON CONFLICT path. Household users:
 *  - one pre-fetch query resolves existing rows for the affected months
 *    (matching either this household OR a legacy member-owned orphan row where
 *    household_id IS NULL) — replacing the old per-item SELECT (the N+1),
 *  - then a single db.batch() does the update/insert per item, stamping
 *    household_id so partner edits converge on the shared row.
 *
 * `householdUserIds` is resolved by the caller (all member ids for a household,
 * or [userId] for a solo user). Validation/audit/cache-invalidation stay in the
 * caller.
 */
export async function dbUpsertBudgets(
  db: D1Queryable,
  params: {
    userId: string;
    householdId: string | null;
    householdUserIds: string[];
    items: Array<{ categoryId: string; month: string; amountCents: number }>;
  },
): Promise<void> {
  const { userId, householdId, items } = params;
  if (items.length === 0) return;

  // Solo user — no household merge needed.
  if (!householdId) {
    await db.batch(
      items.map((i) =>
        db
          .prepare(
            `INSERT INTO budgets (id, user_id, category_id, month, amount_cents)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, category_id, month) DO UPDATE SET
               amount_cents = excluded.amount_cents,
               updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(crypto.randomUUID(), userId, i.categoryId, i.month, i.amountCents),
      ),
    );
    return;
  }

  const members = params.householdUserIds.length > 0 ? params.householdUserIds : [userId];
  const months = [...new Set(items.map((i) => i.month))];
  const monthsPh = months.map(() => "?").join(",");
  const membersPh = members.map(() => "?").join(",");

  // ORDER BY household_id DESC — SQLite sorts NULLs last in DESC, so a real
  // household row wins over a legacy member-owned orphan for the same key.
  const { results } = await db
    .prepare(
      `SELECT id, category_id, month FROM budgets
       WHERE month IN (${monthsPh})
         AND (household_id = ? OR (household_id IS NULL AND user_id IN (${membersPh})))
       ORDER BY household_id DESC`,
    )
    .bind(...months, householdId, ...members)
    .all<{ id: string; category_id: string; month: string }>();

  const existingByKey = new Map<string, string>();
  for (const r of results ?? []) {
    const key = `${r.category_id}|${r.month}`;
    if (!existingByKey.has(key)) existingByKey.set(key, r.id); // first (preferred) wins
  }

  await db.batch(
    items.map((i) => {
      const existingId = existingByKey.get(`${i.categoryId}|${i.month}`);
      if (existingId) {
        return db
          .prepare(
            `UPDATE budgets SET amount_cents = ?, household_id = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          )
          .bind(i.amountCents, householdId, existingId);
      }
      return db
        .prepare(
          `INSERT INTO budgets (id, user_id, household_id, category_id, month, amount_cents)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, householdId, i.categoryId, i.month, i.amountCents);
    }),
  );
}

/**
 * Copy previous month's budget to the destination month (simple ON CONFLICT upsert).
 * Returns the number of rows copied, or 0 if no previous month budget exists.
 *
 * This is the simple path used by the mobile API. The Server Action uses the
 * full household-aware upsertBudgets path.
 */
export async function dbCopyLastMonthBudget(
  db: D1Queryable,
  userId: string,
  whereClause: string,
  scopeBinds: unknown[],
  prevMonthStart: string,
  destMonth: string,
): Promise<number> {
  const { results: prevBudgets } = await db
    .prepare(`SELECT category_id, amount_cents FROM budgets WHERE ${whereClause} AND month = ?`)
    .bind(...scopeBinds, prevMonthStart)
    .all<{ category_id: string; amount_cents: number }>();
  if (!prevBudgets || prevBudgets.length === 0) return 0;

  await db.batch(
    prevBudgets.map((p) =>
      db
        .prepare(
          `INSERT INTO budgets (id, user_id, category_id, month, amount_cents)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, category_id, month) DO UPDATE SET
             amount_cents = excluded.amount_cents,
             updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        )
        .bind(crypto.randomUUID(), userId, p.category_id, destMonth, p.amount_cents),
    ),
  );
  return prevBudgets.length;
}

/**
 * Atomically move budget dollars from one category to another within a month.
 *
 * Both rows move in a SINGLE statement so they can never get out of sync. A
 * CASE expression debits the source and credits the destination, and the whole
 * statement is gated by `(SELECT amount_cents FROM budgets WHERE id = source) >= amount`
 * — SQLite evaluates that subquery against the pre-update value for every
 * candidate row, so EITHER both rows update (2 changes) OR neither does (0).
 *
 * This replaces the earlier two-statement `db.batch([decrement, increment])`,
 * which created money on the insufficient-funds race: D1 only rolls a batch
 * back on a statement *error*, and a guarded UPDATE that matches zero rows is
 * not an error — so the unconditional credit committed while the guarded debit
 * was a no-op, crediting the destination with nothing pulled from the source.
 *
 * Returns:
 *   { ok: true }           — both rows updated
 *   { insufficient: true } — source lacked the funds at write time (no-op)
 */
export async function dbCoverFromCategory(
  db: D1Queryable,
  fromId: string,
  toId: string,
  amountCents: number,
): Promise<{ ok: true } | { insufficient: true }> {
  const res = await db
    .prepare(
      `UPDATE budgets
         SET amount_cents = CASE
               WHEN id = ? THEN amount_cents - ?
               WHEN id = ? THEN amount_cents + ?
             END,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id IN (?, ?)
         AND (SELECT amount_cents FROM budgets WHERE id = ?) >= ?`,
    )
    .bind(fromId, amountCents, toId, amountCents, fromId, toId, fromId, amountCents)
    .run();
  // 2 rows must change (source debited + destination credited) for a valid
  // move. 0 means the guard subquery failed — source lacked the funds.
  if ((res.meta?.changes ?? 0) !== 2) return { insufficient: true };
  return { ok: true };
}

/**
 * Delete a single budget row in household scope.
 * Returns the number of rows changed.
 */
export async function dbDeleteBudget(
  db: D1Queryable,
  id: string,
  whereClause: string,
  scopeBinds: unknown[],
): Promise<number> {
  const res = await db
    .prepare(`DELETE FROM budgets WHERE id = ? AND ${whereClause}`)
    .bind(id, ...scopeBinds)
    .run();
  return res.meta?.changes ?? 0;
}
