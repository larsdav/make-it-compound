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
 * Batch upsert for multiple budget rows (same simple ON CONFLICT logic as dbUpsertBudget).
 * More efficient than calling dbUpsertBudget in a loop for the API batch path.
 */
export async function dbUpsertBudgets(
  db: D1Queryable,
  userId: string,
  items: Array<{ categoryId: string; month: string; amountCents: number }>,
): Promise<void> {
  if (items.length === 0) return;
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
 * Uses a conditional UPDATE on the source (AND amount_cents >= ?) to guard
 * against the read-modify-write race between two concurrent callers.
 *
 * Returns an object:
 *   { ok: true }           — both rows updated
 *   { insufficient: true } — source row's amount dropped between pre-check and write
 */
export async function dbCoverFromCategory(
  db: D1Queryable,
  fromId: string,
  toId: string,
  amountCents: number,
): Promise<{ ok: true } | { insufficient: true }> {
  const results = await db.batch([
    db
      .prepare(`UPDATE budgets SET amount_cents = amount_cents - ?,
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = ? AND amount_cents >= ?`)
      .bind(amountCents, fromId, amountCents),
    db
      .prepare(`UPDATE budgets SET amount_cents = amount_cents + ?,
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = ?`)
      .bind(amountCents, toId),
  ]);
  if ((results[0]?.meta?.changes ?? 0) !== 1) return { insufficient: true };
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
