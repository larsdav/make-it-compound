/**
 * Shared SQL helpers for category sinking-fund targets (migration 0059).
 *
 * One target per (scope, category). Used by the `setCategoryTarget` /
 * `removeCategoryTarget` Server Actions and the `/api/budget/targets` REST
 * mirror (2026-06-12 parity fix) so both write paths stay identical.
 * Progress math stays in lib/category-targets.ts (pure + tested).
 */

import type { D1Queryable } from "@/lib/db/server-session";
import { sharedResourceWhere } from "@/lib/household";

export interface CategoryTargetData {
  categoryId:  string;
  targetCents: number;
  targetDate:  string | null; // YYYY-MM-DD
  note:        string | null;
}

/** Create or update the target for a category (one per scope). */
export async function dbSetCategoryTarget(
  core:        D1Queryable,
  userId:      string,
  householdId: string | null,
  data:        CategoryTargetData,
): Promise<void> {
  const scope = sharedResourceWhere(householdId, userId);

  const existing = await core
    .prepare(`SELECT id FROM category_targets WHERE ${scope.sql} AND category_id = ? LIMIT 1`)
    .bind(...scope.binds, data.categoryId)
    .first<{ id: string }>();

  if (existing) {
    await core
      .prepare(
        `UPDATE category_targets
           SET target_cents = ?, target_date = ?, note = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(data.targetCents, data.targetDate, data.note, existing.id)
      .run();
  } else {
    await core
      .prepare(
        `INSERT INTO category_targets (id, user_id, household_id, category_id, target_cents, target_date, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(), userId, householdId, data.categoryId,
        data.targetCents, data.targetDate, data.note,
      )
      .run();
  }
}

/** Remove a category's target. Returns rows deleted (0 = no target existed). */
export async function dbRemoveCategoryTarget(
  core:        D1Queryable,
  userId:      string,
  householdId: string | null,
  categoryId:  string,
): Promise<number> {
  const scope = sharedResourceWhere(householdId, userId);
  const res = await core
    .prepare(`DELETE FROM category_targets WHERE ${scope.sql} AND category_id = ?`)
    .bind(...scope.binds, categoryId)
    .run();
  return res.meta?.changes ?? 0;
}
