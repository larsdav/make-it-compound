/**
 * Win-of-the-Week detector.
 *
 * Runs Fridays via the weekly cron and finds the BEST genuine win for the
 * caller's week. Returns null if nothing qualifies — the cron then skips
 * the email entirely. "Send nothing" is a real outcome, not a failure.
 *
 * Priority order matches the spec:
 *   1. Category win        (stayed under in highest-spend category)
 *   2. Savings win         (unspent balance > same point last month)
 *   3. Streak win          (3+ login days this week)
 *   4. Debt win            (extra debt payment beyond minimum)
 *   5. Emergency-fund win  (any contribution to emergency_fund goal)
 *   6. No-spend win        (2+ consecutive zero-discretionary days)
 *   7. Budget-setup win    (touched the budget this week)
 */

import type { D1Database } from "@cloudflare/workers-types";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql, sharedResourceWhere, getHouseholdKey } from "@/lib/household";
import { budgetSpendExclusionClauseForUsers } from "@/lib/categories/system";
import type { CompoundEnv } from "@/lib/db/env";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { detectSavingsTransferForUsers } from "@/lib/budget-methods/pay-yourself-first/setup";
import { logger } from "@/lib/log";

const log = logger.child({ module: "wins.detector" });

/**
 * Resolve a household scope once per detection pass so each detector
 * sees consistent ids without re-querying the profile table seven times.
 * Also resolves the transfer-exclusion clause so spend aggregates skip
 * confirmed account-to-account transfers.
 */
async function resolveScope(userId: string, env: WinDetectorDeps) {
  const cfEnv = env as unknown as CompoundEnv;
  const readScope = await getHouseholdReadScope(userId, cfEnv);
  const { householdId } = await getHouseholdKey(userId, cfEnv);
  const txnSc    = householdScopeSql(readScope, "user_id");
  const budgetSc = sharedResourceWhere(householdId, userId);
  const contribSc = sharedResourceWhere(householdId, userId);
  const idsPh = readScope.userIds.map(() => "?").join(",");
  // Household budget-spend exclusion (canonical helper) — matches the household
  // win-detection spend reads.
  const xSc = await budgetSpendExclusionClauseForUsers(readScope.userIds, cfEnv);
  return { readScope, householdId, txnSc, budgetSc, contribSc, idsPh, xSc };
}

export type WinType =
  | "category" | "savings" | "streak" | "debt"
  | "emergency_fund" | "no_spend" | "budget_setup"
  | "pyf_transfer";

export interface DetectedWin {
  winType:      WinType;
  winTitle:     string;
  winNarrative: string;
}

interface WinDetectorDeps {
  DB_CORE:   D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT:  D1Database;
}

function fmtUsd(cents: number): string {
  return `$${Math.round(Math.abs(cents) / 100).toLocaleString()}`;
}

function mondayOfThisWeek(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (dayNum - 1));
  return d.toISOString().slice(0, 10);
}

// ── win 1: category ─────────────────────────────────────────────────────────
async function categoryWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const weekStart = mondayOfThisWeek();
  const { txnSc, budgetSc, householdId, xSc } = await resolveScope(userId, env);

  // Household's #1 spend category this week — ledger seam, primary user's store (one shard today).
  const topRow = await ledgerForUser(userId, env)
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id
       ORDER BY spent DESC LIMIT 1`,
    )
    .bind(...txnSc.binds, weekStart, ...xSc.binds)
    .first<{ category_id: string | null; spent: number }>();
  if (!topRow?.category_id) return null;

  // The household-shared budget for that category, weekly-pro-rated.
  // The JOIN on `categories` pulls a second `household_id` / `user_id` into
  // scope, so the un-aliased columns from sharedResourceWhere's clause would be
  // ambiguous (D1_ERROR: ambiguous column name: household_id — fired from the
  // wins cron for a household user on 2026-06-05; same class as the weekly-score
  // fix of 2026-05-25). Inline a `b.`-prefixed version of the same clause rather
  // than feeding the unqualified helper output through the JOIN. budgetSc.binds
  // still match: [householdId, userId] when in a household, [userId] otherwise.
  const budgetWhereSql = householdId
    ? "(b.household_id = ? OR (b.household_id IS NULL AND b.user_id = ?))"
    : "b.user_id = ?";
  const budgetRow = await env.DB_CORE
    .prepare(
      `SELECT SUM(b.amount_cents) AS amount_cents, MAX(c.name) AS name
       FROM budgets b JOIN categories c ON c.id = b.category_id
       WHERE ${budgetWhereSql} AND b.category_id = ?`,
    )
    .bind(...budgetSc.binds, topRow.category_id)
    .first<{ amount_cents: number; name: string }>();
  if (!budgetRow || !budgetRow.amount_cents) return null;

  const weeklyBudget = Math.round(budgetRow.amount_cents / 4);
  if (weeklyBudget <= 0 || topRow.spent >= weeklyBudget) return null;

  const saved = weeklyBudget - topRow.spent;
  return {
    winType:      "category",
    winTitle:     `Stayed under ${budgetRow.name.toLowerCase()} budget`,
    winNarrative: `You kept ${budgetRow.name.toLowerCase()} under ${fmtUsd(weeklyBudget)} this week — ${fmtUsd(saved)} below where you planned.`,
  };
}

// ── win 2: savings ──────────────────────────────────────────────────────────
async function savingsWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const lastMonth  = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastMonthStart = lastMonth.toISOString().slice(0, 10);
  const sameDayLastMonth = new Date(Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth(), now.getUTCDate()))
    .toISOString().slice(0, 10);

  const { txnSc, xSc } = await resolveScope(userId, env);
  // Ledger seam — household-scoped reads via the primary user's store (one shard today).
  const ledger = ledgerForUser(userId, env);
  const [thisMonth, lastSame] = await Promise.all([
    ledger
      .prepare(`SELECT COALESCE(SUM(amount_cents),0) AS spent FROM transactions
                WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}`)
      .bind(...txnSc.binds, monthStart, ...xSc.binds).first<{ spent: number }>(),
    ledger
      .prepare(`SELECT COALESCE(SUM(amount_cents),0) AS spent FROM transactions
                WHERE ${txnSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`)
      .bind(...txnSc.binds, lastMonthStart, sameDayLastMonth, ...xSc.binds).first<{ spent: number }>(),
  ]);

  const thisSpent = thisMonth?.spent ?? 0;
  const lastSpent = lastSame?.spent ?? 0;
  if (lastSpent <= 0 || thisSpent >= lastSpent) return null;

  const saved = lastSpent - thisSpent;
  return {
    winType:      "savings",
    winTitle:     "Spending less than last month",
    winNarrative: `Same point last month you'd spent ${fmtUsd(lastSpent)} — this month you're at ${fmtUsd(thisSpent)}. That's ${fmtUsd(saved)} you've held onto.`,
  };
}

// ── win 3: streak ───────────────────────────────────────────────────────────
async function streakWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { readScope, idsPh } = await resolveScope(userId, env);
  const row = await env.DB_AUDIT
    .prepare(
      `SELECT COUNT(DISTINCT substr(created_at, 1, 10)) AS days
       FROM audit_log
       WHERE user_id IN (${idsPh}) AND created_at >= ? AND action = 'auth.login'`,
    )
    .bind(...readScope.userIds, sevenDaysAgo)
    .first<{ days: number }>();
  const days = row?.days ?? 0;
  if (days < 3) return null;
  return {
    winType:      "streak",
    winTitle:     `Showed up ${days} days this week`,
    winNarrative: `You checked in ${days} days this week — the people who hit their goals are the ones who keep showing up.`,
  };
}

// ── win 4 + 5: debt + emergency-fund (from savings_goal_contributions) ──────
async function goalContributionWin(
  userId: string,
  env:    WinDetectorDeps,
): Promise<DetectedWin | null> {
  const weekStart = mondayOfThisWeek();
  const { contribSc, householdId } = await resolveScope(userId, env);
  // sharedResourceWhere emits unqualified columns and a variable bind count
  // (2 with a household, 1 without). Both `savings_goal_contributions` and
  // `goals` carry household_id/user_id, so qualify to `c.` to avoid an
  // ambiguous-column error, and keep the placeholder count in lockstep with
  // contribSc.binds — hardcoding the two-? form crashed solo users with
  // "Wrong number of parameter bindings".
  const scopeWhere = householdId
    ? "(c.household_id = ? OR (c.household_id IS NULL AND c.user_id = ?))"
    : "c.user_id = ?";
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT c.amount_cents, c.note, g.name, g.type
       FROM savings_goal_contributions c
       JOIN goals g ON g.id = c.goal_id
       WHERE ${scopeWhere}
         AND c.contributed_at >= ?
       ORDER BY c.amount_cents DESC LIMIT 1`,
    )
    .bind(...contribSc.binds, weekStart)
    .all<{ amount_cents: number; note: string | null; name: string; type: string }>();
  const top = results?.[0];
  if (!top || top.amount_cents <= 0) return null;

  if (top.type === "debt_payoff") {
    return {
      winType:      "debt",
      winTitle:     `Extra debt payment toward ${top.name}`,
      winNarrative: `You put ${fmtUsd(top.amount_cents)} toward ${top.name} this week — every extra dollar saves you interest. That's real progress.`,
    };
  }
  if (top.type === "emergency_fund") {
    return {
      winType:      "emergency_fund",
      winTitle:     `Added to ${top.name}`,
      winNarrative: `You added ${fmtUsd(top.amount_cents)} to ${top.name} this week — your future self is going to thank you.`,
    };
  }
  return null;
}

// ── win 6: no-spend streak ──────────────────────────────────────────────────
async function noSpendWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const { txnSc, xSc } = await resolveScope(userId, env);
  // Ledger seam — household-scoped read via the primary user's store (one shard today).
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT DISTINCT date FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
       ORDER BY date ASC`,
    )
    .bind(...txnSc.binds, since, ...xSc.binds)
    .all<{ date: string }>();
  const spendDays = new Set((results ?? []).map((r) => r.date));

  // Look for the longest run of consecutive zero-spend days in the last 7.
  let longest = 0, current = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    if (!spendDays.has(d)) { current++; longest = Math.max(longest, current); }
    else current = 0;
  }
  if (longest < 2) return null;

  return {
    winType:      "no_spend",
    winTitle:     `${longest}-day no-spend streak`,
    winNarrative: `You went ${longest} days this week without a single discretionary spend. Tiny pauses like this are how the budget starts winning.`,
  };
}

// ── win 7: budget setup engagement ──────────────────────────────────────────
async function budgetSetupWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { readScope, idsPh } = await resolveScope(userId, env);
  const row = await env.DB_AUDIT
    .prepare(
      `SELECT 1 FROM audit_log
       WHERE user_id IN (${idsPh}) AND created_at >= ?
         AND action IN ('budget.upsert','goal.create','goal.update','category.create','category.update')
       LIMIT 1`,
    )
    .bind(...readScope.userIds, since)
    .first<{ "1": number }>();
  if (!row) return null;
  return {
    winType:      "budget_setup",
    winTitle:     "Tuned up your plan this week",
    winNarrative: "You spent time this week refining your budget. The people who win with money are the ones who revisit the plan — that's you.",
  };
}

// ── win 0: pay-yourself-first transfer (method-aware) ───────────────────────
// The PYF method's headline adherence signal: the savings transfer landed
// this month. Best-effort detection (same helper as the PYF dashboard) —
// fires only on 'detected'; non-detected/untrackable is silence, never a
// negative. Only resolves for completed PYF setups, so it costs nothing for
// everyone else. Runs FIRST: for a PYF user this beats the envelope-derived
// wins, which mostly can't fire for them anyway (no category budgets).
async function pyfTransferWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const cfEnv = env as unknown as CompoundEnv;
  const ctx = await getMethodPageContext(cfEnv, userId).catch(() => null);
  if (!ctx || framedMethod(ctx) !== "pay_yourself_first" || !ctx.setup) return null;
  const target = ctx.setup.payYourselfFirstData.savings_target_cents;
  if (target <= 0) return null;

  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const detection = (
    await detectSavingsTransferForUsers(
      [ctx.budgetOwnerId],
      cfEnv,
      monthStart,
      new Map([[ctx.budgetOwnerId, target]]),
    )
  ).get(ctx.budgetOwnerId);
  if (detection?.status !== "detected") return null;
  // Only the week the transfer actually landed — without this the same
  // detected transfer would re-win every remaining week of the month.
  if (!detection.detectedDate || detection.detectedDate < mondayOfThisWeek(now)) return null;

  const amount = detection.detectedAmountCents ?? target;
  return {
    winType:      "pyf_transfer",
    winTitle:     "You paid yourself first",
    winNarrative: `Your ${fmtUsd(amount)} savings transfer landed this month — before anything else got a turn. That's the whole method, working.`,
  };
}

export async function detectWin(userId: string, env: WinDetectorDeps): Promise<DetectedWin | null> {
  const detectors: Array<() => Promise<DetectedWin | null>> = [
    () => pyfTransferWin(userId, env),
    () => categoryWin(userId, env),
    () => savingsWin(userId, env),
    () => streakWin(userId, env),
    () => goalContributionWin(userId, env),
    () => noSpendWin(userId, env),
    () => budgetSetupWin(userId, env),
  ];
  for (const d of detectors) {
    try {
      const w = await d();
      if (w) return w;
    } catch (err) {
      log.error("detector_failed", { err });
    }
  }
  return null;
}

export { mondayOfThisWeek };
