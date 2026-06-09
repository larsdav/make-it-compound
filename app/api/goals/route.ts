/**
 * GET  /api/goals  — list all active goals for the caller
 * POST /api/goals  — create a goal
 *
 * Goals share the existing `goals` table (extended by migration with
 * emoji/color/is_family_visible/archived_at columns). The contribution
 * ledger lives in `savings_goal_contributions`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.goals" });
import { auditAction } from "@/lib/audit";
import { goalCreateSchema } from "@/schemas/domain/goals";
import { projectGoal, resolveGoalCurrentCents } from "@/lib/goals";
import { track } from "@/lib/analytics/track";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql, sharedResourceWhere } from "@/lib/household";
import type { GoalResponse, GoalsResponse } from "@/schemas/api/responses";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";

interface GoalRow {
  id:                      string;
  name:                    string;
  type:                    string;
  emoji:                   string | null;
  color:                   string;
  target_amount_cents:     number;
  current_amount_cents:    number;
  target_date:             string | null;
  is_family_visible:       number;
  status:                  string;
  created_at:              string;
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

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  try {
    const { results: goals } = await env.DB_CORE
      .prepare(
        `SELECT g.id, g.name, g.type, g.emoji, g.color, g.target_amount_cents,
                g.current_amount_cents, g.target_date, g.is_family_visible,
                g.status, g.created_at, g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE ${scope.sql.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")}
           AND g.archived_at IS NULL
         ORDER BY g.created_at DESC`,
      )
      .bind(...scope.binds)
      .all<GoalRow>();

    // Recent-pace lookup: sum of contributions per goal in the last 60 days.
    const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const { results: pace } = await env.DB_CORE
      .prepare(
        `SELECT goal_id, SUM(amount_cents) AS recent_total
         FROM savings_goal_contributions
         WHERE ${scope.sql} AND contributed_at >= ?
         GROUP BY goal_id`,
      )
      .bind(...scope.binds, since)
      .all<{ goal_id: string; recent_total: number }>();
    const recentByGoal = new Map((pace ?? []).map((p) => [p.goal_id, Math.round(p.recent_total / 2)]));

    const items = (goals ?? []).map((g) => {
      const currentAmount = resolveCurrentAmount(g);
      const projection = projectGoal({
        targetCents:         g.target_amount_cents,
        currentCents:        currentAmount,
        targetDate:          g.target_date,
        recentMonthlyCents:  recentByGoal.get(g.id) ?? 0,
      });
      return {
        id:               g.id,
        title:            g.name,
        type:             g.type as GoalResponse["type"],
        emoji:            g.emoji,
        color:            g.color,
        targetAmount:     g.target_amount_cents,
        currentAmount,
        targetDate:       g.target_date,
        isFamilyVisible:  !!g.is_family_visible,
        status:           g.status as GoalResponse["status"],
        accountId:        g.account_id,
        percentComplete:  g.target_amount_cents > 0
          ? Math.min(Math.round((currentAmount / g.target_amount_cents) * 100), 100)
          : 0,
        projection,
      } satisfies GoalResponse;
    });

    return jsonPrivate({ goals: items } satisfies GoalsResponse);
  } catch (err) {
    logger.error("GET /api/goals failed", { userId: user.id, err });
    return serverError();
  }
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = goalCreateSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  const id   = crypto.randomUUID();
  const d    = body.data;
  const { householdId } = await getHouseholdKey(user.id, env);

  // For account-linked goals, snapshot the current balance so progress is
  // measured as a delta forward from today. Without this, every new goal
  // would start partially complete if the linked account already has money.
  let startingBalanceCents: number | null = null;
  let accountId = (d as { accountId?: string | null }).accountId ?? null;
  if (accountId) {
    // Scope the account lookup so a caller can't snapshot a balance from
    // an account they don't own. Accounts are user-scoped (no household_id
    // column) — use the user-list helper so household members' accounts
    // remain linkable, matching the dropdown built on /app/goals.
    const readScope = await getHouseholdReadScope(user.id, env);
    const aSc = householdScopeSql(readScope, "user_id");
    const acct = await core
      .prepare(
        `SELECT current_balance_cents FROM accounts
         WHERE id = ? AND ${aSc.whereClause} LIMIT 1`,
      )
      .bind(accountId, ...aSc.binds)
      .first<{ current_balance_cents: number | null }>();
    if (!acct) {
      // Silently drop the link rather than 4xx — keeps the create flow
      // forgiving for transient race conditions, and the user can re-link
      // from the edit form afterwards.
      accountId = null;
    } else {
      startingBalanceCents = acct.current_balance_cents ?? 0;
    }
  }

  await core
    .prepare(
      `INSERT INTO goals (id, user_id, household_id, name, type, emoji, color,
                          target_amount_cents, current_amount_cents,
                          target_date, is_family_visible, status,
                          account_id, starting_balance_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, ?)`,
    )
    .bind(
      id, user.id, householdId, d.title, d.type, d.emoji ?? null, d.color,
      d.targetAmount, d.targetDate ?? null, d.isFamilyVisible ? 1 : 0,
      accountId, startingBalanceCents,
    )
    .run();

  void auditAction({
    userId:       user.id,
    action:       "goal.create",
    resourceType: "goal",
    resourceId:   id,
    success:      true,
    metadata:     { type: d.type, target_amount: d.targetAmount },
  });

  track(env, "goal_created", {
    userId: user.id,
    value:  d.targetAmount,
    metadata: { type: d.type, family_visible: String(d.isFamilyVisible) },
  });
  await flushBookmark(core);

  return NextResponse.json({ id }, { status: 201 });
}
