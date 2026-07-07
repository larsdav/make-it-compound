"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { dbApplyRoundupToGoal, dbCreateGoal } from "@/lib/mutations";
import { celebrateGoalProgress } from "@/lib/celebrations";
import { getDbs } from "./shared";

/**
 * Apply a round-up amount to a savings goal as a one-shot contribution.
 *
 * This does NOT move bank money — we have no banking ops. It just writes
 * a savings_goal_contributions row so the user sees their goal progress
 * advance. The framing on the dashboard is "if you'd rounded up everything
 * this week, you'd have saved $X — apply to a goal?" which is the
 * gamified-saving UX users love about Acorns without the banking complexity.
 */
const roundupSchema = z.object({
  goal_id:      z.string().uuid(),
  amount_cents: z.number().int().min(1).max(100_00),  // cap at $100/week sanity
});

export async function applyRoundupToGoal(input: { goal_id: string; amount_cents: number }) {
  if (!roundupSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const goal = await core
    .prepare(
      `SELECT id, household_id, target_amount_cents, current_amount_cents, archived_at
       FROM goals WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(input.goal_id, ...scope.binds)
    .first<{ id: string; household_id: string | null; target_amount_cents: number; current_amount_cents: number; archived_at: string | null }>();
  if (!goal || goal.archived_at) return { error: "Goal not found." };

  let completed: boolean;
  let newTotal: number;
  try {
    // D1DatabaseSession is structurally compatible with Pick<D1Database, "prepare" | "batch">.
    // TypeScript accepts this without casting because both types have the same method signatures.
    ({ completed, newTotal } = await dbApplyRoundupToGoal(
      core as unknown as Parameters<typeof dbApplyRoundupToGoal>[0],
      user.id, goal, input.amount_cents,
    ));
  } catch (err) {
    return { error: toUserMessage(err) };
  }

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   input.goal_id,
    success:      true,
    metadata:     { source: "roundup", amount_cents: input.amount_cents, completed },
  });

  // Server-side celebration (WS-4): bell + push for completion/halfway.
  void celebrateGoalProgress(env, {
    goalId:      input.goal_id,
    userId:      user.id,
    prevCents:   goal.current_amount_cents,
    newCents:    newTotal,
    targetCents: goal.target_amount_cents,
  });

  await flushBookmark(core);
  revalidatePath("/app/goals");
  revalidatePath("/app");
  return { completed, newTotal };
}

// ── Goals ────────────────────────────────────────────────────────────────────

export type GoalInput = {
  name: string;
  type: string;
  target_amount: string;
  current_amount: string;
  target_date: string;
  account_id: string;
};

const goalSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.string().max(50),
  target_amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  current_amount: z.string().regex(/^\d*\.?\d{0,2}$/),
  target_date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/),
  account_id: z.string(),
});

export async function createGoal(input: GoalInput) {
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  let goalId: string;
  try {
    goalId = await dbCreateGoal(core, user.id, householdId, {
      name:               input.name,
      type:               input.type,
      targetAmountCents:  Math.round(parseFloat(input.target_amount || "0") * 100),
      currentAmountCents: Math.round(parseFloat(input.current_amount || "0") * 100),
      targetDate:         input.target_date || null,
      accountId:          input.account_id || null,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "goal.create",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     {
      name:               input.name,
      type:               input.type,
      target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
      target_date:        input.target_date || null,
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function updateGoal(id: string, input: GoalInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!goalSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const res = await core
      .prepare(
        `UPDATE goals SET
           name                 = ?,
           type                 = ?,
           target_amount_cents  = ?,
           current_amount_cents = ?,
           target_date          = ?,
           account_id           = ?,
           updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${scope.sql}`,
      )
      .bind(
        input.name,
        input.type,
        Math.round(parseFloat(input.target_amount || "0") * 100),
        Math.round(parseFloat(input.current_amount || "0") * 100),
        input.target_date || null,
        input.account_id || null,
        id,
        ...scope.binds,
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Goal not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   id,
    success:      true,
    metadata:     {
      name:                input.name,
      type:                input.type,
      target_amount_cents: Math.round(parseFloat(input.target_amount || "0") * 100),
      target_date:         input.target_date || null,
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function deleteGoal(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const res = await core
      .prepare(`DELETE FROM goals WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Goal not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "goal.delete",
    resourceType: "goal",
    resourceId:   id,
    success:      true,
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}
