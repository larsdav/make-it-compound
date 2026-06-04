/**
 * Shared SQL helpers for category mutations.
 *
 * Accepts any D1Queryable. Cache invalidation and revalidatePath stay in the caller.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Update a category's name/icon/color/is_income/kind/flow_role.
 * Scoped to user_id OR household_id so household members can edit shared categories.
 * Returns the number of rows changed.
 */
export async function dbUpdateCategory(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  id: string,
  data: {
    name: string;
    icon: string | null;
    color: string | null;
    isIncome: 0 | 1;
    kind: string;
    flowRole: string | null;
  },
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE categories SET name = ?, icon = ?, color = ?, is_income = ?, kind = ?, flow_role = ?
       WHERE id = ?
         AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
    )
    .bind(data.name, data.icon, data.color, data.isIncome, data.kind, data.flowRole, id, userId, householdId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Archive or unarchive a category.
 * Scoped to user_id OR household_id.
 * Returns the number of rows changed.
 */
export async function dbArchiveCategory(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  id: string,
  archive: boolean,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE categories SET is_archived = ?
       WHERE id = ?
         AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
    )
    .bind(archive ? 1 : 0, id, userId, householdId)
    .run();
  return res.meta?.changes ?? 0;
}
