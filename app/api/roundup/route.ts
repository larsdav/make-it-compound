/**
 * GET /api/roundup — weekly round-up opportunity, mobile mirror of the web
 * dashboard's RoundupCard. Same 7-day window query as the dashboard
 * (app/(app)/app/page.tsx roundupWindowTxnsP) + the same eligible-goals
 * shaping (active, unarchived, still short of target via
 * resolveGoalCurrentCents). "Applying" the round-up on mobile goes through
 * the existing goal-contribution endpoint — no money moves, it just records
 * a savings_goal_contributions row (see lib/roundup.ts).
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import { computeWeeklyRoundup } from "@/lib/roundup";
import { resolveGoalCurrentCents } from "@/lib/goals";
import type { RoundupResponse } from "@/schemas/api/responses";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env   = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);
  const sc    = householdScopeSql(scope, "user_id");

  const sevenDaysAgoIso = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);

  const [txnsRes, goalsRes] = await Promise.all([
    ledgerForUser(user.id, env)
      .prepare(
        `SELECT amount_cents, date FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND amount_cents > 0`,
      )
      .bind(...sc.binds, sevenDaysAgoIso)
      .all<{ amount_cents: number; date: string }>(),
    env.DB_CORE
      .prepare(
        `SELECT g.id, g.name, g.emoji, g.target_amount_cents, g.current_amount_cents,
                g.account_id, g.starting_balance_cents,
                a.current_balance_cents AS account_balance_cents
         FROM goals g
         LEFT JOIN accounts a ON a.id = g.account_id
         WHERE ${householdScopeSql(scope, "g.user_id").whereClause}
           AND g.status = 'active' AND g.archived_at IS NULL`,
      )
      .bind(...sc.binds)
      .all<{
        id: string; name: string; emoji: string | null;
        target_amount_cents: number; current_amount_cents: number;
        account_id: string | null; starting_balance_cents: number | null;
        account_balance_cents: number | null;
      }>(),
  ]);

  const roundup = computeWeeklyRoundup(txnsRes.results ?? []);
  const eligibleGoals = (goalsRes.results ?? [])
    .map((g) => ({
      id: g.id,
      name: g.name,
      emoji: g.emoji,
      currentAmountCents: resolveGoalCurrentCents({
        accountId:            g.account_id,
        startingBalanceCents: g.starting_balance_cents,
        accountBalanceCents:  g.account_balance_cents,
        currentAmountCents:   g.current_amount_cents,
      }),
      targetAmountCents: g.target_amount_cents,
    }))
    .filter((g) => g.currentAmountCents < g.targetAmountCents);

  const body: RoundupResponse = {
    totalCents:  roundup.totalCents,
    txnCount:    roundup.txnCount,
    windowStart: roundup.windowStart,
    eligibleGoals,
  };
  return jsonPrivate(body, { maxAge: 300, staleWhileRevalidate: 3600 });
}
