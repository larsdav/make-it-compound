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
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { contributionSchema } from "@/schemas/domain/goals";

export async function POST(
  req:  NextRequest,
  ctx:  { params: Promise<{ goalId: string }> },
) {
  const { goalId } = await ctx.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const body = contributionSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();
  const goal = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, target_amount_cents, current_amount_cents, archived_at
       FROM goals WHERE id = ? LIMIT 1`,
    )
    .bind(goalId)
    .first<{ id: string; user_id: string; target_amount_cents: number; current_amount_cents: number; archived_at: string | null }>();

  if (!goal || goal.user_id !== user.id || goal.archived_at) return notFound();

  const { amount, note } = body.data;
  const newTotal = Math.max(goal.current_amount_cents + amount, 0);
  const completed = newTotal >= goal.target_amount_cents;

  const contribId = crypto.randomUUID();
  const now = new Date().toISOString();

  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(
        `INSERT INTO savings_goal_contributions
           (id, goal_id, user_id, amount_cents, note, contributed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(contribId, goalId, user.id, amount, note ?? null, now),
    env.DB_CORE
      .prepare(
        `UPDATE goals SET
           current_amount_cents = ?,
           status = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(newTotal, completed ? "completed" : "active", goalId, user.id),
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
