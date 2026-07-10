/**
 * Progress surface data — score trend, streaks, win history, badges.
 * One shared helper behind BOTH clients (web /app/progress server page and
 * GET /api/progress for mobile), per the REST-mirror contract.
 *
 * Streak semantics are TOLERANCE-BANDED (2026-07-09 engagement audit):
 *   • Green weeks — consecutive score weeks at 70+. Weeks with no row
 *     (cron gap, pre-signup) pause a run, never zero it. Score weeks come
 *     from the shared HOUSEHOLD resolver (lib/health-score-read — one row
 *     per week, viewer's own row preferred), the same source the dashboard
 *     card reads, so Progress and the dashboard can never show different
 *     scores (the 2026-07-10 47-vs-79 report).
 *   • Months under budget — a completed month counts when it had a budget
 *     (≥1 `budgets` row) and total budget-judgment spend ≤ total envelope
 *     (amount + rollover). Months with NO budget rows are unknown → pause.
 *     Only an actually-over month breaks a run. Current month never judged.
 * "Best" runs are what badge grants key off, so a badge can never be lost.
 *
 * Month spend follows the budget-page contract (CLAUDE.md): household-scoped,
 * `budgetSpendExclusionClause` (transfers + one-offs), split shares folded in,
 * refunds netted per category and floored at 0, income categories dropped.
 * v1 limitation (documented in specs/engagement-and-progress.md): months
 * under budget derives from the classic `budgets` table, so method users
 * without per-category budgets rows (envelope, 50/30/20, PYF, custom) see
 * `available: false` and the green-week streak carries the page for them —
 * the health score is computed weekly for every method.
 *
 * Cached per user in KV (6h TTL) — a reflective surface, not a live one.
 * Score writes bust it eagerly: scoreOneUser (weekly cron + on-demand
 * /api/health-score/compute) calls invalidateProgressCache for every
 * household member, so a fresh score never lags here behind the dashboard.
 * Badge evaluation runs on every cache MISS and grants silently
 * (lib/achievements — see the noise rationale there).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdScoreHistory } from "@/lib/health-score-read";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { loadSplitsInRange } from "@/lib/transactions/splits";
import { BADGES, type BadgeDef } from "@/lib/achievements/badges";
import { grantAchievements, listAchievements } from "@/lib/achievements";
import { logger } from "@/lib/log";

const log = logger.child({ module: "progress" });

const GREEN_SCORE_THRESHOLD = 70;
const SCORE_HISTORY_WEEKS = 52;
const WINS_LIMIT = 12;
const MONTH_WINDOW = 12; // completed months judged for the under-budget streak
const CACHE_TTL_SECONDS = 6 * 60 * 60;

// v2: scoreHistory switched from user-scoped rows to the shared household
// resolver (2026-07-10) — bumped so stale user-scoped payloads age out.
const cacheKey = (userId: string) => `progress:${userId}:v2`;

/** Bust the cached progress payload — call after an out-of-band badge grant
 *  (celebration seams, net-worth cron) so the shelf doesn't lag the moment
 *  by up to the 6h TTL. Best-effort. */
export async function invalidateProgressCache(
  kv: CompoundEnv["KV_CACHE"],
  userId: string,
): Promise<void> {
  try {
    await kv.delete(cacheKey(userId));
  } catch { /* TTL will catch up */ }
}

export interface ProgressBadge extends BadgeDef {
  earnedAt: string | null;
}

export interface ProgressData {
  /** Oldest-first weekly score points (≤52). */
  scoreHistory: Array<{ weekStart: string; score: number }>;
  currentScore: number | null;
  /** vs the prior recorded week; null with <2 points. */
  scoreDelta: number | null;
  greenWeeks: { current: number; best: number; threshold: number };
  monthsUnderBudget: {
    /** False when no completed month in the window had budgets rows. */
    available: boolean;
    current: number;
    best: number;
    /** Oldest-first judged months; onBudget null = no budget that month. */
    months: Array<{ month: string; onBudget: boolean | null }>;
  };
  /** Newest-first celebrated wins (≤12). */
  wins: Array<{ weekStart: string; winType: string; winTitle: string; winNarrative: string }>;
  /** Full catalog, earned or not — locked badges render greyed with their
   *  earn condition. Order matches the catalog. */
  badges: ProgressBadge[];
  memberSince: string | null;
}

/** Longest and trailing runs of `ok` entries. Entries are ordered oldest →
 *  newest; `null` entries (no data) PAUSE a run — skipped by both counters. */
export function computeRuns(ordered: Array<boolean | null>): { current: number; best: number } {
  let best = 0;
  let run = 0;
  for (const ok of ordered) {
    if (ok === null) continue;      // no data — pause
    run = ok ? run + 1 : 0;
    if (run > best) best = run;
  }
  let current = 0;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const ok = ordered[i];
    if (ok === null) continue;      // no data — pause
    if (!ok) break;
    current++;
  }
  return { current, best };
}

/** 'YYYY-MM' keys for the last `n` COMPLETED months (oldest first), UTC. */
export function completedMonthKeys(n: number, now: Date = new Date()): string[] {
  const keys: string[] = [];
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth(); // current month index — excluded
  for (let i = n; i >= 1; i--) {
    const d = new Date(Date.UTC(y, m - i, 1));
    keys.push(d.toISOString().slice(0, 7));
  }
  return keys;
}

async function computeMonthsUnderBudget(
  userId: string,
  env: CompoundEnv,
): Promise<ProgressData["monthsUnderBudget"]> {
  const monthKeys = completedMonthKeys(MONTH_WINDOW);
  const fromDate = `${monthKeys[0]}-01`;
  const lastKey = monthKeys[monthKeys.length - 1]!;
  const toDate = `${lastKey}-31`; // string compare — inclusive month end

  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");
  const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);
  const xSc = budgetSpendExclusionClause(transferIds);

  const [budgetsRes, spendRes, categories, splitsA, splitsB] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT substr(month, 1, 7) AS ym,
                SUM(amount_cents + COALESCE(rollover_cents, 0)) AS budgeted
         FROM budgets
         WHERE ${sc.whereClause} AND month >= ? AND month <= ?
         GROUP BY ym`,
      )
      .bind(...sc.binds, fromDate, toDate)
      .all<{ ym: string; budgeted: number }>(),
    ledgerForUser(userId, env)
      .prepare(
        `SELECT substr(date, 1, 7) AS ym, category_id, SUM(amount_cents) AS cents
         FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date <= ?${xSc.sql}
         GROUP BY ym, category_id`,
      )
      .bind(...sc.binds, fromDate, toDate, ...xSc.binds)
      .all<{ ym: string; category_id: string | null; cents: number }>(),
    getCategoriesForScope(scope.userIds, env),
    // Split shares under NULL-category parents — folded in per the budget-page
    // contract. loadSplitsInRange is LIMIT-bounded, so chunk the year in two.
    loadSplitsInRange(env, scope.userIds, fromDate, `${monthKeys[5]}-31`, { excludeOneOffs: true }),
    loadSplitsInRange(env, scope.userIds, `${monthKeys[6]}-01`, toDate, { excludeOneOffs: true }),
  ]);

  const budgetedByMonth = new Map<string, number>();
  for (const b of budgetsRes.results ?? []) budgetedByMonth.set(b.ym, b.budgeted ?? 0);

  const incomeIds = new Set(categories.filter((c) => c.is_income).map((c) => c.id));
  const transferIdSet = new Set(transferIds);

  // month → category → net cents (refunds subtract; floored at 0 on read).
  const spendByMonthCat = new Map<string, Map<string, number>>();
  const add = (ym: string, categoryId: string | null, cents: number) => {
    if (!categoryId || incomeIds.has(categoryId)) return;
    let byCat = spendByMonthCat.get(ym);
    if (!byCat) spendByMonthCat.set(ym, (byCat = new Map()));
    byCat.set(categoryId, (byCat.get(categoryId) ?? 0) + cents);
  };
  for (const r of spendRes.results ?? []) add(r.ym, r.category_id, r.cents ?? 0);
  for (const s of [...splitsA, ...splitsB]) {
    if (s.category_id && transferIdSet.has(s.category_id)) continue;
    add(s.date.slice(0, 7), s.category_id, s.amount_cents);
  }

  const months = monthKeys.map((month) => {
    const budgeted = budgetedByMonth.get(month) ?? 0;
    if (budgeted <= 0) return { month, onBudget: null };
    let spent = 0;
    for (const cents of spendByMonthCat.get(month)?.values() ?? []) {
      spent += Math.max(cents, 0);
    }
    return { month, onBudget: spent <= budgeted };
  });

  const runs = computeRuns(months.map((m) => m.onBudget));
  return {
    available: months.some((m) => m.onBudget !== null),
    current: runs.current,
    best: runs.best,
    months,
  };
}

/** Compute (uncached) — exported for tests. */
export async function computeProgressForUser(
  userId: string,
  env: CompoundEnv,
): Promise<ProgressData> {
  const [scoreRows, winsRes, profileRow, setupRow, statsRow, monthsUnderBudget] =
    await Promise.all([
      // Household-deduped, newest-first — the same resolver the dashboard
      // card reads, so the two surfaces always show the same score.
      getHouseholdScoreHistory(userId, env, SCORE_HISTORY_WEEKS),
      env.DB_CORE
        .prepare(
          `SELECT week_start, win_type, win_title, win_narrative
           FROM weekly_wins WHERE user_id = ?
           ORDER BY week_start DESC LIMIT ?`,
        )
        .bind(userId, WINS_LIMIT)
        .all<{ week_start: string; win_type: string; win_title: string; win_narrative: string }>(),
      env.DB_CORE
        .prepare(`SELECT created_at FROM profiles WHERE id = ? LIMIT 1`)
        .bind(userId)
        .first<{ created_at: string }>(),
      env.DB_CORE
        .prepare(
          `SELECT 1 AS done FROM budget_setup
           WHERE user_id = ? AND completed_at IS NOT NULL LIMIT 1`,
        )
        .bind(userId)
        .first<{ done: number }>(),
      // Milestone counts — household-visible data, same sharing semantics as
      // the health score (both members may earn the same badge).
      (async () => {
        const scope = await getHouseholdReadScope(userId, env);
        const sc = householdScopeSql(scope, "user_id");
        return env.DB_CORE
          .prepare(
            `SELECT
               (SELECT COUNT(*) FROM goals WHERE ${sc.whereClause} AND status = 'completed') AS goalsCompleted,
               (SELECT COUNT(*) FROM debts WHERE ${sc.whereClause} AND balance_cents = 0 AND original_balance_cents > 0) AS debtsPaid,
               (SELECT MAX(net_worth_cents) FROM net_worth_snapshots WHERE ${sc.whereClause}) AS maxNetWorth,
               (SELECT COUNT(*) FROM weekly_wins WHERE user_id = ?) AS winsCount`,
          )
          .bind(...sc.binds, ...sc.binds, ...sc.binds, userId)
          .first<{ goalsCompleted: number; debtsPaid: number; maxNetWorth: number | null; winsCount: number }>();
      })(),
      computeMonthsUnderBudget(userId, env),
    ]);

  const scoreHistory = scoreRows
    .map((r) => ({ weekStart: r.scoreDate, score: r.score }))
    .reverse();
  const greenRuns = computeRuns(scoreHistory.map((s) => s.score >= GREEN_SCORE_THRESHOLD));
  const currentScore = scoreHistory.at(-1)?.score ?? null;
  const prevScore = scoreHistory.at(-2)?.score ?? null;

  // ── Evaluate + silently grant any newly earned badges ──────────────────
  const goalsCompleted = statsRow?.goalsCompleted ?? 0;
  const debtsPaid = statsRow?.debtsPaid ?? 0;
  const maxNetWorth = statsRow?.maxNetWorth ?? 0;
  const winsCount = statsRow?.winsCount ?? 0;
  const memberSince = profileRow?.created_at ?? null;
  const memberDays = memberSince
    ? (Date.now() - new Date(memberSince).getTime()) / 86_400_000
    : 0;

  const earnedNow: Array<{ key: string; meta?: Record<string, unknown> }> = [];
  const earnIf = (cond: boolean, key: string, meta?: Record<string, unknown>) => {
    if (cond) earnedNow.push({ key, meta });
  };
  earnIf(setupRow?.done === 1, "foundation");
  earnIf(memberDays >= 365, "one_year_in");
  earnIf(winsCount >= 10, "win_collector_10", { winsCount });
  earnIf(greenRuns.best >= 4, "green_weeks_4", { best: greenRuns.best });
  earnIf(greenRuns.best >= 12, "green_weeks_12", { best: greenRuns.best });
  earnIf(monthsUnderBudget.best >= 3, "under_budget_3", { best: monthsUnderBudget.best });
  earnIf(monthsUnderBudget.best >= 6, "under_budget_6", { best: monthsUnderBudget.best });
  earnIf(monthsUnderBudget.best >= 12, "under_budget_12", { best: monthsUnderBudget.best });
  earnIf(goalsCompleted >= 1, "goal_getter", { goalsCompleted });
  earnIf(debtsPaid >= 1, "debt_slayer", { debtsPaid });
  earnIf(maxNetWorth >= 10_000_00, "net_worth_10k");
  earnIf(maxNetWorth >= 100_000_00, "net_worth_100k");
  await grantAchievements(env.DB_CORE, userId, earnedNow);

  const earned = await listAchievements(env.DB_CORE, userId);
  const earnedAtByKey = new Map(earned.map((e) => [e.key, e.earnedAt]));
  const badges: ProgressBadge[] = BADGES.map((b) => ({
    ...b,
    earnedAt: earnedAtByKey.get(b.key) ?? null,
  }));

  return {
    scoreHistory,
    currentScore,
    scoreDelta: currentScore !== null && prevScore !== null ? currentScore - prevScore : null,
    greenWeeks: { current: greenRuns.current, best: greenRuns.best, threshold: GREEN_SCORE_THRESHOLD },
    monthsUnderBudget,
    wins: (winsRes.results ?? []).map((w) => ({
      weekStart: w.week_start,
      winType: w.win_type,
      winTitle: w.win_title,
      winNarrative: w.win_narrative,
    })),
    badges,
    memberSince,
  };
}

/** KV-cached entry point (6h). Both clients call this. */
export async function getProgressForUser(
  userId: string,
  env: CompoundEnv,
): Promise<ProgressData> {
  const key = cacheKey(userId);
  try {
    const cached = await env.KV_CACHE.get(key, "json");
    if (cached) return cached as ProgressData;
  } catch { /* cache miss path below */ }

  const data = await computeProgressForUser(userId, env);
  try {
    await env.KV_CACHE.put(key, JSON.stringify(data), { expirationTtl: CACHE_TTL_SECONDS });
  } catch (err) {
    log.warn("progress_cache_put_failed", { userId, err });
  }
  return data;
}
