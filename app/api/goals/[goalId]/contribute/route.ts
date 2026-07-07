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
import { celebrateGoalProgress } from "@/lib/celebrations";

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
  const contribId = crypto.randomUUID();
  const now = new Date().toISOString();

  // Atomic running-total update. The balance is incremented off the CURRENT
  // row value IN SQL (clamped to [0, target_amount_cents]) rather than a
  // pre-read snapshot, so two concurrent contributions each advance the total
  // instead of both starting from the same number and one being lost (the
  // stale-read TOCTOU). RETURNING hands back the post-update total. The clamp
  // applies to the running total, not the contribution row — the user's
  // intended amount is preserved in the ledger even when the clamp caps the
  // goal (e.g. "$100 contributed, only $40 needed to finish"). Negative
  // amounts still withdraw; the floor stays 0.
  const batchResults = await env.DB_CORE.batch([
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
           current_amount_cents = MAX(0, MIN(current_amount_cents + ?1, target_amount_cents)),
           status = CASE WHEN current_amount_cents + ?1 >= target_amount_cents THEN 'completed' ELSE 'active' END,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?2
         RETURNING current_amount_cents`,
      )
      .bind(amount, goalId),
  ]);

  const updatedRow = (batchResults[1]?.results?.[0] ?? null) as { current_amount_cents: number } | null;
  const newTotal = updatedRow?.current_amount_cents
    ?? Math.min(Math.max(goal.current_amount_cents + amount, 0), goal.target_amount_cents);
  const completed = newTotal >= goal.target_amount_cents;

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { contribution_id: contribId, amount, completed },
  });

  // Server-side celebration (WS-4): completion/halfway bell + push — the
  // client confetti only fires if someone's looking at the screen.
  void celebrateGoalProgress(env, {
    goalId,
    userId:      user.id,
    prevCents:   goal.current_amount_cents,
    newCents:    newTotal,
    targetCents: goal.target_amount_cents,
  });

  return NextResponse.json({
    contributionId: contribId,
    newTotal,
    completed,
  });
}
