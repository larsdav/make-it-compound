/**
 * PATCH  /api/goals/[goalId]/contribute/[contributionId]  — edit one entry
 * DELETE /api/goals/[goalId]/contribute/[contributionId]  — remove one entry
 *
 * Both recompute the goal's cached `current_amount_cents` from the FULL
 * contribution ledger after the mutation, then re-clamp to [0, target] —
 * exactly the same clamp the POST contribute path applies. We recompute from
 * the ledger sum rather than nudging the cached total by a delta because the
 * cached total is clamped (it can diverge from the raw ledger sum), so a
 * delta-based update would drift over repeated edits.
 *
 * Account-linked goals derive progress live from the linked account and have
 * no manual ledger to edit, so these refuse to touch a linked goal.
 *
 * 404 on non-owner / wrong goal — never disclose existence.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { contributionSchema } from "@/schemas/domain/goals";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { celebrateGoalProgress } from "@/lib/celebrations";

type GoalRow = {
  id:                   string;
  user_id:              string;
  household_id:         string | null;
  target_amount_cents:  number;
  current_amount_cents: number;
  account_id:           string | null;
  archived_at:          string | null;
};

async function loadGoalAndEntry(
  goalId:         string,
  contributionId: string,
  userId:         string,
  env:            Awaited<ReturnType<typeof getEnvAsync>>,
) {
  const { householdId } = await getHouseholdKey(userId, env);
  const scope = sharedResourceWhere(householdId, userId);

  const goal = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, household_id, target_amount_cents, current_amount_cents, account_id, archived_at
       FROM goals WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(goalId, ...scope.binds)
    .first<GoalRow>();

  if (!goal || goal.archived_at) return { goal: null, entry: null, scope };

  // The contribution must belong to this goal. Scope by goal_id (already
  // ownership-checked above) so a malicious contributionId from another
  // goal is a no-op.
  const entry = await env.DB_CORE
    .prepare(
      `SELECT id, amount_cents FROM savings_goal_contributions
       WHERE id = ? AND goal_id = ? LIMIT 1`,
    )
    .bind(contributionId, goalId)
    .first<{ id: string; amount_cents: number }>();

  return { goal, entry, scope };
}

/** Recompute clamped total from the ledger and persist it. */
async function recomputeGoalTotal(
  goal: GoalRow,
  env:  Awaited<ReturnType<typeof getEnvAsync>>,
): Promise<{ newTotal: number; completed: boolean }> {
  const sumRow = await env.DB_CORE
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM savings_goal_contributions WHERE goal_id = ?`,
    )
    .bind(goal.id)
    .first<{ total: number }>();

  const rawTotal  = sumRow?.total ?? 0;
  const newTotal  = Math.min(Math.max(rawTotal, 0), goal.target_amount_cents);
  const completed = newTotal >= goal.target_amount_cents;

  // Defense-in-depth ownership guard on the write — goal ownership was already
  // verified by loadGoalAndEntry, but the UPDATE should be self-contained.
  await env.DB_CORE
    .prepare(
      `UPDATE goals SET
         current_amount_cents = ?,
         status = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?
         AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
    )
    .bind(newTotal, completed ? "completed" : "active", goal.id, goal.user_id, goal.household_id ?? null)
    .run();

  // Server-side celebration (WS-4). prev = the pre-edit cached total; the
  // once-ever dedupe ids make this safe even if a concurrent write skews it.
  void celebrateGoalProgress(env, {
    goalId:      goal.id,
    userId:      goal.user_id,
    prevCents:   goal.current_amount_cents,
    newCents:    newTotal,
    targetCents: goal.target_amount_cents,
  });

  return { newTotal, completed };
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ goalId: string; contributionId: string }> },
) {
  const { goalId, contributionId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = contributionSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();
  const { goal, entry } = await loadGoalAndEntry(goalId, contributionId, user.id, env);
  if (!goal || !entry) return notFound();
  if (goal.account_id) {
    return badRequest("This goal is linked to an account; its progress updates automatically.");
  }

  const { amount, note } = body.data;

  await env.DB_CORE
    .prepare(
      `UPDATE savings_goal_contributions
         SET amount_cents = ?, note = ?
       WHERE id = ? AND goal_id = ?`,
    )
    .bind(amount, note ?? null, contributionId, goalId)
    .run();

  const { newTotal, completed } = await recomputeGoalTotal(goal, env);

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { contribution_id: contributionId, edited_amount: amount, completed },
  });

  return NextResponse.json({ contributionId, newTotal, completed });
}

export async function DELETE(
  _req: NextRequest,
  ctx:  { params: Promise<{ goalId: string; contributionId: string }> },
) {
  const { goalId, contributionId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const { goal, entry } = await loadGoalAndEntry(goalId, contributionId, user.id, env);
  if (!goal || !entry) return notFound();
  if (goal.account_id) {
    return badRequest("This goal is linked to an account; its progress updates automatically.");
  }

  await env.DB_CORE
    .prepare(`DELETE FROM savings_goal_contributions WHERE id = ? AND goal_id = ?`)
    .bind(contributionId, goalId)
    .run();

  const { newTotal, completed } = await recomputeGoalTotal(goal, env);

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { deleted_contribution_id: contributionId, completed },
  });

  return NextResponse.json({ newTotal, completed });
}
