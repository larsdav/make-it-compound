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
import { resolveGoalCurrentCents } from "@/lib/goals";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql, sharedResourceWhere } from "@/lib/household";
import type { GoalDetailResponse } from "@/schemas/api/responses";

interface GoalRow {
  id:                      string;
  user_id:                 string;
  household_id:            string | null;
  name:                    string;
  type:                    string;
  emoji:                   string | null;
  color:                   string;
  target_amount_cents:     number;
  current_amount_cents:    number;
  target_date:             string | null;
  is_family_visible:       number;
  status:                  string;
  archived_at:             string | null;
  account_id:              string | null;
  starting_balance_cents:  number | null;
  account_balance_cents:   number | null;
}

function resolveCurrentAmount(g: GoalRow): number {
  return resolveGoalCurrentCents({
    accountId:            g.account_id,
    startingBalanceCents: g.starting_balance_cents,
    accountBalanceCents:  g.account_balance_cents,
    currentAmountCents:   g.current_amount_cents,
  });
}

async function loadAccessible(goalId: string, userId: string, env: Awaited<ReturnType<typeof getEnvAsync>>) {
  const { householdId } = await getHouseholdKey(userId, env);
  const scope = sharedResourceWhere(householdId, userId);
  const qualifiedScope = scope.sql.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id");
  const row = await env.DB_CORE
    .prepare(
      `SELECT g.id, g.user_id, g.household_id, g.name, g.type, g.emoji, g.color, g.target_amount_cents,
              g.current_amount_cents, g.target_date, g.is_family_visible, g.status,
              g.archived_at, g.account_id, g.starting_balance_cents,
              a.current_balance_cents AS account_balance_cents
       FROM goals g
       LEFT JOIN accounts a ON a.id = g.account_id
       WHERE g.id = ? AND ${qualifiedScope} LIMIT 1`,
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

  // Defense-in-depth: scope contributions to the caller's user/household even
  // though goal ownership was already verified above.
  const { results: contribs } = await env.DB_CORE
    .prepare(
      `SELECT id, amount_cents, note, contributed_at
       FROM savings_goal_contributions
       WHERE goal_id = ?
         AND (user_id = ? OR household_id = ?)
       ORDER BY contributed_at DESC
       LIMIT 100`,
    )
    .bind(goalId, goal.user_id, goal.household_id ?? null)
    .all<{ id: string; amount_cents: number; note: string | null; contributed_at: string }>();

  const body = {
    id:              goal.id,
    title:           goal.name,
    type:            goal.type as GoalDetailResponse["type"],
    emoji:           goal.emoji,
    color:           goal.color,
    targetAmount:    goal.target_amount_cents,
    currentAmount:   resolveCurrentAmount(goal),
    targetDate:      goal.target_date,
    isFamilyVisible: !!goal.is_family_visible,
    status:          goal.status as GoalDetailResponse["status"],
    accountId:       goal.account_id,
    contributions:   (contribs ?? []).map((c) => ({
      id:             c.id,
      amount_cents:   c.amount_cents,
      note:           c.note,
      contributed_at: c.contributed_at,
    })),
  } satisfies GoalDetailResponse;
  return NextResponse.json(body);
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
  const d = body.data as typeof body.data & { accountId?: string | null };
  if (d.title           !== undefined) { sets.push("name = ?");                vals.push(d.title); }
  if (d.type            !== undefined) { sets.push("type = ?");                vals.push(d.type); }
  if (d.emoji           !== undefined) { sets.push("emoji = ?");               vals.push(d.emoji ?? null); }
  if (d.color           !== undefined) { sets.push("color = ?");               vals.push(d.color); }
  if (d.targetAmount    !== undefined) { sets.push("target_amount_cents = ?"); vals.push(d.targetAmount); }
  if (d.targetDate      !== undefined) { sets.push("target_date = ?");         vals.push(d.targetDate ?? null); }
  if (d.isFamilyVisible !== undefined) { sets.push("is_family_visible = ?");   vals.push(d.isFamilyVisible ? 1 : 0); }
  if (d.accountId       !== undefined && d.accountId !== goal.account_id) {
    // Account link changed — re-snapshot the starting balance so progress
    // counts forward from now on the new account.
    let nextAccountId: string | null = d.accountId ?? null;
    let newStart: number | null = null;
    if (nextAccountId) {
      // Scope the lookup — caller must own (or share household-scope on) the
      // account they're re-linking to. Silently null out the link if not, so
      // the rest of the PATCH still applies.
      const readScope = await getHouseholdReadScope(user.id, env);
      const aSc = householdScopeSql(readScope, "user_id");
      const acct = await env.DB_CORE
        .prepare(
          `SELECT current_balance_cents FROM accounts
           WHERE id = ? AND ${aSc.whereClause} LIMIT 1`,
        )
        .bind(nextAccountId, ...aSc.binds)
        .first<{ current_balance_cents: number | null }>();
      if (!acct) {
        nextAccountId = null;
      } else {
        newStart = acct.current_balance_cents ?? 0;
      }
    }
    sets.push("account_id = ?");
    vals.push(nextAccountId);
    sets.push("starting_balance_cents = ?");
    vals.push(newStart);
  }

  if (sets.length === 0) return NextResponse.json({ ok: true });
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  // Defense-in-depth ownership guard on the write — the loadAccessible
  // pre-check above already verified access, but the UPDATE should be
  // self-contained (matches the DELETE handler below).
  await env.DB_CORE
    .prepare(
      `UPDATE goals SET ${sets.join(", ")}
       WHERE id = ?
         AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
    )
    .bind(...vals, goalId, goal.user_id, goal.household_id ?? null)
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

  // Defense-in-depth ownership guard on the write — the pre-check above already
  // verified access, but the UPDATE should be self-contained.
  await env.DB_CORE
    .prepare(
      `UPDATE goals SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                        updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?
         AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
    )
    .bind(goalId, goal.user_id, goal.household_id ?? null)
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
