/**
 * POST /api/goals/[goalId]/contribute
 *
 * Add a contribution (positive) or withdrawal (negative) to a goal. Writes
 * a row to `savings_goal_contributions` AND updates the cached
 * `goals.current_amount_cents`. Atomic via D1 batch.
 *
 * Auto-marks the goal as `completed` the moment cumulative contributions
 * reach the target. Useful for triggering the celebration UI without a
 * separate poll.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { contributionSchema } from "@/schemas/domain/goals";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";

export async function POST(
  req:  NextRequest,
  ctx:  { params: Promise<{ goalId: string }> },
) {
  const { goalId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = contributionSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const goal = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, household_id, target_amount_cents, current_amount_cents, archived_at
       FROM goals WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(goalId, ...scope.binds)
    .first<{ id: string; user_id: string; household_id: string | null; target_amount_cents: number; current_amount_cents: number; archived_at: string | null }>();

  if (!goal || goal.archived_at) return notFound();

  const { amount, note } = body.data;
  // Clamp the running total to [0, target_amount_cents]. Overcontributing
  // past the target left the UI stuck at 100% while the dollar number
  // kept ticking up. Negative amounts can still withdraw — floor stays 0.
  // The clamp applies to the FINAL running total, not the contribution
  // row itself, so the user's intended contribution amount is preserved
  // in the ledger (helpful for "I meant to put in $100 but only $40 was
  // needed to finish" audit cases).
  const rawTotal  = goal.current_amount_cents + amount;
  const newTotal  = Math.min(Math.max(rawTotal, 0), goal.target_amount_cents);
  const completed = newTotal >= goal.target_amount_cents;

  const contribId = crypto.randomUUID();
  const now = new Date().toISOString();

  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(
        `INSERT INTO savings_goal_contributions
           (id, goal_id, user_id, household_id, amount_cents, note, contributed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(contribId, goalId, user.id, goal.household_id, amount, note ?? null, now),
    env.DB_CORE
      .prepare(
        `UPDATE goals SET
           current_amount_cents = ?,
           status = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(newTotal, completed ? "completed" : "active", goalId),
  ]);

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { contribution_id: contribId, amount, completed },
  });

  return NextResponse.json({
    contributionId: contribId,
    newTotal,
    completed,
  });
}
