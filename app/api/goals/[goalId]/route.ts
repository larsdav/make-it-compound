/**
 * GET    /api/goals/[goalId]  — goal + contribution history
 * PATCH  /api/goals/[goalId]  — update title/target/color/etc.
 * DELETE /api/goals/[goalId]  — soft delete (archived_at)
 *
 * All routes return 404 on non-owner — never disclose existence.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { goalPatchSchema } from "@/schemas/domain/goals";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";

interface GoalRow {
  id:                   string;
  user_id:              string;
  name:                 string;
  type:                 string;
  emoji:                string | null;
  color:                string;
  target_amount_cents:  number;
  current_amount_cents: number;
  target_date:          string | null;
  is_family_visible:    number;
  status:               string;
  archived_at:          string | null;
}

async function loadAccessible(goalId: string, userId: string, env: Awaited<ReturnType<typeof getEnvAsync>>) {
  const { householdId } = await getHouseholdKey(userId, env);
  const scope = sharedResourceWhere(householdId, userId);
  const row = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, name, type, emoji, color, target_amount_cents,
              current_amount_cents, target_date, is_family_visible, status, archived_at
       FROM goals WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(goalId, ...scope.binds)
    .first<GoalRow>();
  if (!row || row.archived_at) return null;
  return row;
}

export async function GET(
  _req: NextRequest,
  ctx:  { params: Promise<{ goalId: string }> },
) {
  const { goalId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const goal = await loadAccessible(goalId, user.id, env);
  if (!goal) return notFound();

  const { results: contribs } = await env.DB_CORE
    .prepare(
      `SELECT id, amount_cents, note, contributed_at
       FROM savings_goal_contributions
       WHERE goal_id = ?
       ORDER BY contributed_at DESC
       LIMIT 100`,
    )
    .bind(goalId)
    .all<{ id: string; amount_cents: number; note: string | null; contributed_at: string }>();

  return NextResponse.json({
    id:              goal.id,
    title:           goal.name,
    type:            goal.type,
    emoji:           goal.emoji,
    color:           goal.color,
    targetAmount:    goal.target_amount_cents,
    currentAmount:   goal.current_amount_cents,
    targetDate:      goal.target_date,
    isFamilyVisible: !!goal.is_family_visible,
    status:          goal.status,
    contributions:   (contribs ?? []).map((c) => ({
      id:            c.id,
      amount:        c.amount_cents,
      note:          c.note,
      contributedAt: c.contributed_at,
    })),
  });
}

export async function PATCH(
  req:  NextRequest,
  ctx:  { params: Promise<{ goalId: string }> },
) {
  const { goalId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = goalPatchSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();
  const goal = await loadAccessible(goalId, user.id, env);
  if (!goal) return notFound();

  const sets: string[] = [];
  const vals: Array<string | number | null> = [];
  const d = body.data;
  if (d.title           !== undefined) { sets.push("name = ?");                vals.push(d.title); }
  if (d.type            !== undefined) { sets.push("type = ?");                vals.push(d.type); }
  if (d.emoji           !== undefined) { sets.push("emoji = ?");               vals.push(d.emoji ?? null); }
  if (d.color           !== undefined) { sets.push("color = ?");               vals.push(d.color); }
  if (d.targetAmount    !== undefined) { sets.push("target_amount_cents = ?"); vals.push(d.targetAmount); }
  if (d.targetDate      !== undefined) { sets.push("target_date = ?");         vals.push(d.targetDate ?? null); }
  if (d.isFamilyVisible !== undefined) { sets.push("is_family_visible = ?");   vals.push(d.isFamilyVisible ? 1 : 0); }

  if (sets.length === 0) return NextResponse.json({ ok: true });
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  await env.DB_CORE
    .prepare(`UPDATE goals SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...vals, goalId)
    .run();

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  ctx:  { params: Promise<{ goalId: string }> },
) {
  const { goalId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const goal = await loadAccessible(goalId, user.id, env);
  if (!goal) return notFound();

  await env.DB_CORE
    .prepare(
      `UPDATE goals SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                        updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(goalId)
    .run();

  void auditAction({
    userId:       user.id,
    action:       "goal.delete",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
  });

  return NextResponse.json({ ok: true });
}
