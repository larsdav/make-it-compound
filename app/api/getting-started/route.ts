/**
 * GET  /api/getting-started — the post-onboarding setup checklist, mobile
 *      mirror of the web dashboard's GettingStartedChecklist (items are
 *      computed server-side from real data; definitions MUST stay in
 *      lockstep with app/(app)/app/DashboardBelowFold.tsx).
 * POST /api/getting-started/dismiss (body-less POST here) — mirror of the
 *      dismissGettingStarted Server Action (app/(app)/_actions/profile.ts):
 *      stamps profiles.getting_started_dismissed = 1. Not a cached profile
 *      column — no invalidateProfileCache needed.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { NextResponse } from "next/server";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import type { GettingStartedResponse } from "@/schemas/api/responses";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env   = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);
  const sc    = householdScopeSql(scope, "user_id");

  const [accountRow, budgetRow, goalRow, ruleRow, profileRow] = await Promise.all([
    env.DB_CORE
      .prepare(`SELECT 1 AS x FROM accounts WHERE ${sc.whereClause} LIMIT 1`)
      .bind(...sc.binds).first<{ x: number }>(),
    env.DB_CORE
      .prepare(`SELECT 1 AS x FROM budgets WHERE ${sc.whereClause} LIMIT 1`)
      .bind(...sc.binds).first<{ x: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT 1 AS x FROM goals
         WHERE ${sc.whereClause} AND status = 'active' AND archived_at IS NULL LIMIT 1`,
      )
      .bind(...sc.binds).first<{ x: number }>(),
    env.DB_CORE
      .prepare(`SELECT 1 AS x FROM category_rules WHERE ${sc.whereClause} LIMIT 1`)
      .bind(...sc.binds).first<{ x: number }>(),
    env.DB_CORE
      .prepare(`SELECT getting_started_dismissed FROM profiles WHERE id = ? LIMIT 1`)
      .bind(user.id).first<{ getting_started_dismissed: number }>(),
  ]);

  const hasBank   = !!accountRow;
  const hasBudget = !!budgetRow;
  const hasGoal   = !!goalRow;

  // Same items, order, copy, and done-conditions as the web dashboard
  // (DashboardBelowFold.tsx) — the two clients must show the same checklist.
  const items = [
    { key: "bank",       label: "Connect a Bank Account",            done: hasBank,   href: "/app/accounts",      hint: "Pulls your last 90 days of transactions automatically." },
    { key: "budget",     label: "Set Up Your First Budget Category", done: hasBudget, href: "/app/budget",        hint: "Start with rent, groceries, and one fun category." },
    { key: "goal",       label: "Create a Savings Goal",             done: hasGoal,   href: "/app/goals",         hint: "Even a $500 emergency fund counts." },
    { key: "categorize", label: "Categorize a Transaction",          done: !!ruleRow, href: "/app/transactions",  hint: "Compound learns from corrections and applies them next time." },
    { key: "subs",       label: "Review Your Subscriptions",         done: false,     href: "/app/subscriptions", hint: "We flag price hikes and ones you may have forgotten." },
  ];

  const body: GettingStartedResponse = {
    items,
    dismissed: profileRow?.getting_started_dismissed === 1,
    essentialsDone: hasBank && hasBudget && hasGoal,
  };
  return jsonPrivate(body, { maxAge: 60, staleWhileRevalidate: 300 });
}

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(`UPDATE profiles SET getting_started_dismissed = 1 WHERE id = ?`)
    .bind(user.id)
    .run();
  return NextResponse.json({ ok: true });
}
