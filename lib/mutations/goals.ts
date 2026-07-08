/**
 * Shared SQL helpers for goal and round-up mutations.
 *
 * Accepts any D1Queryable (D1Database or D1DatabaseSession). Audit, revalidatePath,
 * and analytics stay in the caller.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Apply a round-up contribution to a goal. Atomically writes a contribution row
 * and updates the goal's current_amount_cents + status in a single batch.
 *
 * Returns { completed, newTotal } — newTotal is capped at target_amount_cents.
 */
export async function dbApplyRoundupToGoal(
  db: D1Queryable,
  userId: string,
  goal: {
    id: string;
    household_id: string | null;
    target_amount_cents: number;
    current_amount_cents: number;
  },
  amountCents: number,
): Promise<{ completed: boolean; newTotal: number }> {
  // Pre-read snapshot drives the status flag (unchanged from prior behavior);
  // the running total itself is incremented atomically in SQL below.
  const preNewTotal = Math.min(Math.max(goal.current_amount_cents + amountCents, 0), goal.target_amount_cents);
  const preStatus   = preNewTotal >= goal.target_amount_cents ? "completed" : "active";

  // Atomic running-total update — increment off the CURRENT row value IN SQL
  // (clamped to [0, target]) rather than the pre-read snapshot, so two
  // concurrent round-ups each advance the total instead of both starting from
  // the same number and one being lost (stale-read TOCTOU). Mirrors
  // POST /api/goals/[goalId]/contribute; RETURNING hands back the post-update
  // total.
  const batchResults = await db.batch<{ current_amount_cents: number }>([
    db.prepare(
      `INSERT INTO savings_goal_contributions
         (id, goal_id, user_id, household_id, amount_cents, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(), goal.id, userId, goal.household_id,
      amountCents, "Round-up savings (weekly)",
    ),
    db.prepare(
      `UPDATE goals SET
         current_amount_cents = MAX(0, MIN(current_amount_cents + ?, target_amount_cents)),
         status = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?
       RETURNING current_amount_cents`,
    ).bind(amountCents, preStatus, goal.id),
  ]);

  const updatedRow = batchResults[1]?.results?.[0] ?? null;
  const newTotal   = updatedRow?.current_amount_cents ?? preNewTotal;
  const completed  = newTotal >= goal.target_amount_cents;

  return { completed, newTotal };
}

/**
 * Insert a new goal. Returns the generated UUID.
 *
 * Single writer for both the web Server Action and the REST mirror. `emoji`,
 * `color`, and `isFamilyVisible` are optional and default to the schema
 * defaults (0017_goals_visual_family_coach_extras: emoji NULL, color '#10B981',
 * is_family_visible 0) so a caller that doesn't collect them (the web form)
 * behaves exactly as the old column-omitting INSERT did.
 */
export async function dbCreateGoal(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  data: {
    name: string;
    type: string;
    targetAmountCents: number;
    currentAmountCents: number;
    targetDate: string | null;
    accountId: string | null;
    startingBalanceCents?: number | null;
    emoji?: string | null;
    color?: string;
    isFamilyVisible?: boolean;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO goals (id, user_id, household_id, name, type, emoji, color,
                          target_amount_cents, current_amount_cents, target_date,
                          is_family_visible, account_id, status, starting_balance_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    )
    .bind(
      id,
      userId,
      householdId,
      data.name,
      data.type,
      data.emoji ?? null,
      data.color ?? "#10B981",
      data.targetAmountCents,
      data.currentAmountCents,
      data.targetDate,
      data.isFamilyVisible ? 1 : 0,
      data.accountId,
      data.startingBalanceCents ?? null,
    )
    .run();
  return id;
}

/**
 * Update an existing goal. Scoped to the household.
 * Returns the number of rows changed.
 */
export async function dbUpdateGoal(
  db: D1Queryable,
  id: string,
  whereClause: string,
  scopeBinds: unknown[],
  data: {
    name: string;
    type: string;
    targetAmountCents: number;
    currentAmountCents: number;
    targetDate: string | null;
    accountId: string | null;
  },
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE goals SET
         name                 = ?,
         type                 = ?,
         target_amount_cents  = ?,
         current_amount_cents = ?,
         target_date          = ?,
         account_id           = ?,
         updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND ${whereClause}`,
    )
    .bind(
      data.name,
      data.type,
      data.targetAmountCents,
      data.currentAmountCents,
      data.targetDate,
      data.accountId,
      id,
      ...scopeBinds,
    )
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Delete (hard-delete) a goal. Scoped to the household.
 * Returns the number of rows changed.
 */
export async function dbDeleteGoal(
  db: D1Queryable,
  id: string,
  whereClause: string,
  scopeBinds: unknown[],
): Promise<number> {
  const res = await db
    .prepare(`DELETE FROM goals WHERE id = ? AND ${whereClause}`)
    .bind(id, ...scopeBinds)
    .run();
  return res.meta?.changes ?? 0;
}
