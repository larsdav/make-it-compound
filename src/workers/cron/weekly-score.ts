/**
 * Weekly Budget Health Score cron — runs Mondays at 06:00 UTC.
 *
 * For each user with a completed onboarding AND an active or trialing
 * subscription, compute a 0–100 health score for the prior week and
 * write a row to `budget_health_scores`. The dashboard
 * <BudgetHealthScore /> component reads the latest row per user.
 *
 * Idempotent via `UNIQUE (user_id, score_date)` — re-running the same
 * Monday is a no-op.
 */

import type { D1Database, Ai, KVNamespace } from "@cloudflare/workers-types";
import {
  computeHealthScore,
  mondayOfWeek,
} from "@/lib/health-score";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { invalidateProgressCache } from "@/lib/progress";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { methodBudget } from "@/lib/budget-methods/headline-budget";
import { detectSavingsTransferForUsers } from "@/lib/budget-methods/pay-yourself-first/setup";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { scanAndEnqueue, ENGAGEMENT_ELIGIBLE_SQL, adminEmailBind } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";
import type { Queue } from "@cloudflare/workers-types";

const log = logger.child({ module: "cron.weekly-score" });

interface WeeklyScoreEnv {
  DB_CORE:      D1Database;
  DB_LEDGER:    D1Database;
  DB_AUDIT:     D1Database;
  AI:           Ai;
  KV_CACHE:     KVNamespace;
  FANOUT_QUEUE: Queue<unknown>;
  ANALYTICS?:   import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?:  string;
  /** Platform-admin email — engagement-eligibility bypass (see fanout-producer). */
  ADMIN_EMAIL?:  string;
}

/** Producer page size — ids per keyset-pagination scan. The expensive
 *  per-user work runs later in the fanout consumer, so this just bounds the
 *  producer's own result-set size, not the total users covered. */
const SCAN_PAGE = 1_000;

/**
 * Score a single user for a given Monday. Exported so `/api/health-score/compute`
 * can let the user kick off their own score on demand when the weekly cron
 * hasn't fired (or skipped them, e.g. they signed up after Monday 09:00 UTC).
 */
export async function scoreOneUser(
  userId:    string,
  scoreDate: string,
  env:       WeeklyScoreEnv,
): Promise<void> {
  // Household-aware: spend + budgets reflect the WHOLE household.
  // The score row is still keyed per-user (one row per member per week),
  // but every member in a household ends up with the same score because
  // they all see the same inputs. That only holds if EVERY input is
  // household-scoped — the transfer/reward exclusion must be the union of
  // all members' category ids (cashflowExclusionClauseForUsers), never the
  // scored user's own list: household transactions categorized under one
  // member's transfer categories would count as the OTHER member's spend,
  // splitting the household's scores (the 2026-07-10 47-vs-79 bug).
  const cfEnv = env as unknown as CompoundEnv;
  const scope = await getHouseholdReadScope(userId, cfEnv);
  const txnSc = householdScopeSql(scope, "user_id");
  const { householdId } = await getHouseholdKey(userId, cfEnv);
  const budgetScope = sharedResourceWhere(householdId, userId);
  const xSc = await cashflowExclusionClauseForUsers(scope.userIds, cfEnv);

  // Household income = sum of every member's declared monthly_income_cents.
  const idsPh = scope.userIds.map(() => "?").join(",");
  const incomeRow = await env.DB_CORE
    .prepare(`SELECT COALESCE(SUM(monthly_income_cents), 0) AS total
              FROM profiles WHERE id IN (${idsPh})`)
    .bind(...scope.userIds)
    .first<{ total: number }>();
  const monthlyTakeHomeCents = incomeRow?.total ?? 0;

  // Pre-paycheck saving (401k/match/HSA) + declared gross, household-summed.
  // Folds into the savings sub-score so heavy pre-tax savers aren't scored as
  // if they save nothing — same basis as the analytics "real savings rate" card.
  const pretax = await loadHouseholdPretax(userId, cfEnv);

  // Spend in the prior 7-day window (UTC).
  const weekStart = new Date(scoreDate + "T00:00:00Z");
  const weekStartIso = new Date(weekStart.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);

  // `excluded_from_rate = 0` drops user-marked one-offs (migration 0067) from
  // BOTH the savings factor and the budget-adherence factor of the health score
  // — a genuine emergency-fund spend the user flagged shouldn't tank either.
  // The per-category `catSpendRes` below intentionally omits the filter so the
  // top-categories breakdown still reflects real spending.
  const spendRow = await ledgerForUser(userId, env)
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0 AND excluded_from_rate = 0${xSc.sql}`,
    )
    .bind(...txnSc.binds, weekStartIso, scoreDate, ...xSc.binds)
    .first<{ total_cents: number }>();
  const spentCents = spendRow?.total_cents ?? 0;

  // Weekly-pro-rated budget total + per-category top 3.
  // The JOIN on `categories` pulls a second `user_id` / `household_id` into
  // scope, so the un-aliased columns inside sharedResourceWhere's clause
  // would be ambiguous (D1_ERROR: ambiguous column name: user_id, fired on
  // /api/health-score/compute on 2026-05-25). Inline a `b.`-prefixed
  // version of the same where clause here instead of feeding the unqualified
  // helper output through the JOIN.
  const budgetWhereSql = householdId
    ? "(b.household_id = ? OR (b.household_id IS NULL AND b.user_id = ?))"
    : "b.user_id = ?";
  // Filter budgets to the month of scoreDate. Without this we'd sum every
  // historical month a user has ever budgeted, blowing up the "monthly
  // budgeted" figure by N months and making the score unreliable after
  // month 1.
  const budgetMonth = `${scoreDate.slice(0, 7)}-01`;
  const budgetsRes = await env.DB_CORE
    .prepare(
      `SELECT b.category_id, SUM(b.amount_cents) AS amount_cents, MAX(c.name) AS name
       FROM budgets b LEFT JOIN categories c ON c.id = b.category_id
       WHERE ${budgetWhereSql} AND b.month = ?
       GROUP BY b.category_id`,
    )
    .bind(...budgetScope.binds, budgetMonth)
    .all<{ category_id: string; amount_cents: number; name: string | null }>();
  const monthlyBudgeted = (budgetsRes.results ?? []).reduce((s, r) => s + r.amount_cents, 0);
  const budgetedCents = Math.round(monthlyBudgeted / 4);

  const catSpendRes = await ledgerForUser(userId, env)
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent_cents
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id
       ORDER BY spent_cents DESC
       LIMIT 3`,
    )
    .bind(...txnSc.binds, weekStartIso, scoreDate, ...xSc.binds)
    .all<{ category_id: string | null; spent_cents: number }>();

  const budgetByCat = new Map<string, { amount: number; name: string | null }>();
  for (const b of budgetsRes.results ?? []) {
    budgetByCat.set(b.category_id, { amount: Math.round(b.amount_cents / 4), name: b.name });
  }

  const topCategories = (catSpendRes.results ?? []).map((r) => {
    const meta = r.category_id ? budgetByCat.get(r.category_id) : undefined;
    return {
      name:     meta?.name ?? "Uncategorized",
      spent:    r.spent_cents,
      budgeted: meta?.amount ?? 0,
    };
  });

  // Method-aware scoring: the legacy `budgets` table is only populated for the
  // three-bucket / Plan-Ahead method, so `budgetedCents` above is 0 for
  // zero-based / envelope / 50-30-20 / PYF users — grading them against a $0
  // budget. Replace it with the method's own monthly ceiling (weekly = /4)
  // resolved from method_data. Plan Ahead keeps the budgets-table figure it
  // already computed (it's the method that owns that table). PYF additionally
  // swaps the category sub-score for the savings-transfer signal (best-effort).
  // Best-effort throughout: a resolution failure keeps the legacy inputs.
  let methodWeeklyBudgetCents: number | null = null;
  let pyfInput: { transferStatus: "detected" | "not_detected" | "untrackable" } | undefined;
  try {
    const methodCtx = await getMethodPageContext(cfEnv, userId);
    const method = framedMethod(methodCtx);
    if (methodCtx.setup) {
      const mb = methodBudget(methodCtx.setup);
      if (mb.known && method !== "plan_ahead") {
        methodWeeklyBudgetCents = Math.round(mb.budgetedCents / 4);
      }
      if (method === "pay_yourself_first") {
        const detection = (
          await detectSavingsTransferForUsers(
            [methodCtx.budgetOwnerId],
            cfEnv,
            `${scoreDate.slice(0, 7)}-01`,
            new Map([[methodCtx.budgetOwnerId, methodCtx.setup.payYourselfFirstData.savings_target_cents]]),
          )
        ).get(methodCtx.budgetOwnerId);
        pyfInput = { transferStatus: detection?.status ?? "untrackable" };
      }
    }
  } catch (err) {
    log.warn("method_score_inputs_failed", { userId, err });
  }

  // Engagement signal — any household member with an audit_log row this
  // week counts as engagement (the household, not the individual, is the
  // unit being scored).
  const auditRow = await env.DB_AUDIT
    .prepare(
      `SELECT action FROM audit_log
       WHERE user_id IN (${idsPh}) AND created_at >= ?
       LIMIT 1`,
    )
    .bind(...scope.userIds, new Date(weekStart.getTime() - 7 * 86_400_000).toISOString())
    .first<{ action: string }>();
  const loggedIn = !!auditRow;
  const manualAction = !!auditRow && !auditRow.action.startsWith("auth.");

  const { score, components } = computeHealthScore({
    monthlyTakeHomeCents,
    spentCents,
    budgetedCents: methodWeeklyBudgetCents ?? budgetedCents,
    topCategories,
    loggedIn,
    manualAction,
    payYourselfFirst: pyfInput,
    pretax401kCents:  pretax.four01kCents,
    pretaxMatchCents: pretax.matchCents,
    pretaxHsaCents:   pretax.hsaCents,
    grossIncomeCents: pretax.grossIncomeCents || null,
  });

  // Narrative is generated lazily on first dashboard read
  // (/api/health-score/latest → lib/ai/health-narrative.ts), NOT here — most
  // scored users never open the dashboard in a given week, so generating a
  // sentence for all of them eagerly was the bulk of this cron's AI cost.
  // Store NULL; the read path fills it in and persists it back on first view.
  // On conflict we deliberately do NOT overwrite an existing narrative so a
  // re-run (or the on-demand /compute path) doesn't discard one already shown.
  await env.DB_CORE
    .prepare(
      `INSERT INTO budget_health_scores (id, user_id, score, score_date, components, narrative)
       VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT (user_id, score_date) DO UPDATE SET
         score      = excluded.score,
         components = excluded.components`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      score,
      scoreDate,
      JSON.stringify(components),
    )
    .run();

  // A fresh score changes the Progress surface (trend, current score, green
  // weeks), which is KV-cached for 6h — bust every household member's cached
  // payload so Progress never lags the dashboard after a Monday cron run or
  // an on-demand /api/health-score/compute. Best-effort (never throws).
  await Promise.all(
    scope.userIds.map((id) => invalidateProgressCache(env.KV_CACHE, id)),
  );
}

/**
 * Producer: scan every eligible user (onboarded + active/trialing sub) and
 * enqueue one `weekly_score` fanout message each. The per-user scoring
 * (scoreOneUser) runs in the fanout consumer. Idempotent via
 * UNIQUE(user_id, score_date), so a queue retry is a no-op.
 *
 * Was an inline `BATCH_SIZE=200` cursor loop that only covered 200 users per
 * weekly run — everyone past the first 200 got scored once every ceil(N/200)
 * weeks. Fanning out gives full coverage every run.
 */
export async function runWeeklyScoreCron(env: WeeklyScoreEnv): Promise<void> {
  const scoreDate = mondayOfWeek();
  const runDate   = new Date().toISOString();

  const enqueued = await scanAndEnqueue(
    env.FANOUT_QUEUE,
    async (cursor, limit) => {
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT p.id AS user_id
           FROM profiles p
           WHERE p.onboarding_completed_at IS NOT NULL
             AND ${ENGAGEMENT_ELIGIBLE_SQL}
             AND p.id > ?
           ORDER BY p.id
           LIMIT ?`,
        )
        .bind(adminEmailBind(env), cursor, limit)
        .all<{ user_id: string }>();
      return (results ?? []).map((r) => r.user_id);
    },
    (userId) => ({ kind: "weekly_score", userId, scoreDate, runDate }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "weekly_score", enqueued);
  recordCronMetric(env, "weekly_score", enqueued);
  log.info("enqueued", { users: enqueued, week: scoreDate });
}
