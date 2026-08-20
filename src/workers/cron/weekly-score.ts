/**
 * Weekly Budget Health Score cron — runs Mondays at 06:00 UTC.
 *
 * For each user with a completed onboarding AND an active or trialing
 * subscription, compute a 0–100 health score and write a row to
 * `budget_health_scores`. The money factors grade a trailing 28-day window
 * (see lib/health-score.ts basis note); engagement stays weekly; the cadence
 * is still one row per Monday. The dashboard <BudgetHealthScore /> component
 * reads the latest row per user.
 *
 * Idempotent via `UNIQUE (user_id, score_date)` — re-running the same
 * Monday is a no-op.
 */

import type { D1Database, Ai, KVNamespace } from "@cloudflare/workers-types";
import {
  computeHealthScore,
  mondayOfWeek,
  scoreWindowFor,
  prorateMonthlyCents,
  type ScoreExplanation,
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

  // Money factors grade the month's PACE — month-to-date spend vs. the
  // monthly plan prorated to days elapsed (previous full month on early-month
  // Mondays) — see the basis note in lib/health-score.ts. Every monthly
  // figure (take-home, pretax, gross, budgets) is prorated onto the same
  // window via prorateMonthlyCents.
  const weekStart = new Date(scoreDate + "T00:00:00Z");
  const window = scoreWindowFor(scoreDate);
  const windowTakeHomeCents = prorateMonthlyCents(monthlyTakeHomeCents, window);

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
    .bind(...txnSc.binds, window.windowStart, window.windowEnd, ...xSc.binds)
    .first<{ total_cents: number }>();
  const spentCents = spendRow?.total_cents ?? 0;

  // Window-prorated budget total + per-category top 3.
  // The JOIN on `categories` pulls a second `user_id` / `household_id` into
  // scope, so the un-aliased columns inside sharedResourceWhere's clause
  // would be ambiguous (D1_ERROR: ambiguous column name: user_id, fired on
  // /api/health-score/compute on 2026-05-25). Inline a `b.`-prefixed
  // version of the same where clause here instead of feeding the unqualified
  // helper output through the JOIN.
  const budgetWhereSql = householdId
    ? "(b.household_id = ? OR (b.household_id IS NULL AND b.user_id = ?))"
    : "b.user_id = ?";
  // Filter budgets to the WINDOW's month (windowStart is always the 1st —
  // the score month for MTD, the prior month for previous_month). Without
  // this we'd sum every historical month a user has ever budgeted, blowing
  // up the "monthly budgeted" figure by N months and making the score
  // unreliable after month 1.
  const budgetMonth = window.windowStart;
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
  const budgetedCents = prorateMonthlyCents(monthlyBudgeted, window);

  const catSpendRes = await ledgerForUser(userId, env)
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent_cents
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id
       ORDER BY spent_cents DESC
       LIMIT 3`,
    )
    .bind(...txnSc.binds, window.windowStart, window.windowEnd, ...xSc.binds)
    .all<{ category_id: string | null; spent_cents: number }>();

  // The largest individual purchases in the window — the "what was spent
  // where" detail the explanation surfaces (same exclusions as the graded
  // spend, incl. user-marked one-offs, so the list explains the number that
  // was actually scored).
  const topTxnRes = await ledgerForUser(userId, env)
    .prepare(
      `SELECT date, COALESCE(merchant_name, name) AS label, amount_cents, category_id
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0 AND excluded_from_rate = 0${xSc.sql}
       ORDER BY amount_cents DESC
       LIMIT 5`,
    )
    .bind(...txnSc.binds, window.windowStart, window.windowEnd, ...xSc.binds)
    .all<{ date: string; label: string | null; amount_cents: number; category_id: string | null }>();

  const budgetByCat = new Map<string, { amount: number; name: string | null }>();
  for (const b of budgetsRes.results ?? []) {
    budgetByCat.set(b.category_id, { amount: prorateMonthlyCents(b.amount_cents, window), name: b.name });
  }

  // Resolve real names for categories the budgets JOIN didn't cover (top
  // categories AND top transactions) — without this every unbudgeted (or
  // method-managed) category rendered as "Uncategorized" in the breakdown,
  // which is exactly the opacity the persisted explanation exists to fix.
  const unnamedIds = [
    ...new Set(
      [
        ...(catSpendRes.results ?? []).map((r) => r.category_id),
        ...(topTxnRes.results ?? []).map((r) => r.category_id),
      ].filter((id): id is string => !!id && !budgetByCat.get(id)?.name),
    ),
  ];
  const namesById = new Map<string, string>();
  if (unnamedIds.length > 0) {
    const ph = unnamedIds.map(() => "?").join(",");
    const { results: nameRows } = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...unnamedIds)
      .all<{ id: string; name: string }>();
    for (const r of nameRows ?? []) namesById.set(r.id, r.name);
  }
  const categoryName = (id: string | null): string | null =>
    id ? budgetByCat.get(id)?.name ?? namesById.get(id) ?? null : null;

  const topCategories = (catSpendRes.results ?? []).map((r) => {
    const meta = r.category_id ? budgetByCat.get(r.category_id) : undefined;
    return {
      name:     categoryName(r.category_id) ?? "Uncategorized",
      spent:    r.spent_cents,
      budgeted: meta?.amount ?? 0,
    };
  });

  // Method-aware scoring: the legacy `budgets` table is only populated for the
  // three-bucket / Plan-Ahead method, so `budgetedCents` above is 0 for
  // zero-based / envelope / 50-30-20 / PYF users — grading them against a $0
  // budget. Replace it with the method's own monthly ceiling (window-
  // normalized) resolved from method_data. Plan Ahead keeps the budgets-table
  // figure it already computed (it's the method that owns that table). PYF
  // additionally swaps the category sub-score for the savings-transfer signal
  // (best-effort). Best-effort throughout: a resolution failure keeps the
  // legacy inputs.
  let methodWindowBudgetCents: number | null = null;
  let methodSlug: string | null = null;
  let pyfInput: {
    transferStatus: "detected" | "partial" | "not_detected" | "untrackable";
    savedCents?:  number;
    targetCents?: number;
  } | undefined;
  try {
    const methodCtx = await getMethodPageContext(cfEnv, userId);
    const method = framedMethod(methodCtx);
    methodSlug = method;
    if (methodCtx.setup) {
      const mb = methodBudget(methodCtx.setup);
      if (mb.known && method !== "plan_ahead") {
        methodWindowBudgetCents = prorateMonthlyCents(mb.budgetedCents, window);
      }
      if (method === "pay_yourself_first") {
        // Detect in the WINDOW's month (windowStart is always the 1st), so a
        // previous_month-basis score checks the month it's actually grading.
        const detection = (
          await detectSavingsTransferForUsers(
            [methodCtx.budgetOwnerId],
            cfEnv,
            window.windowStart,
            new Map([[methodCtx.budgetOwnerId, methodCtx.setup.payYourselfFirstData.savings_target_cents]]),
          )
        ).get(methodCtx.budgetOwnerId);
        // Pass the running total + target so a 'partial' month scores
        // proportionally rather than at the flat neutral floor.
        pyfInput = {
          transferStatus: detection?.status ?? "untrackable",
          savedCents:     detection?.savedCents,
          targetCents:    methodCtx.setup.payYourselfFirstData.savings_target_cents,
        };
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

  const windowBudgetCents = methodWindowBudgetCents ?? budgetedCents;
  const windowPretax401k  = prorateMonthlyCents(pretax.four01kCents, window);
  const windowPretaxMatch = prorateMonthlyCents(pretax.matchCents, window);
  const windowPretaxHsa   = prorateMonthlyCents(pretax.hsaCents, window);

  const { score, components, savingsRatePct } = computeHealthScore({
    takeHomeCents: windowTakeHomeCents,
    spentCents,
    budgetedCents: windowBudgetCents,
    topCategories,
    loggedIn,
    manualAction,
    payYourselfFirst: pyfInput,
    pretax401kCents:  windowPretax401k,
    pretaxMatchCents: windowPretaxMatch,
    pretaxHsaCents:   windowPretaxHsa,
    grossIncomeCents: pretax.grossIncomeCents ? prorateMonthlyCents(pretax.grossIncomeCents, window) : null,
  });

  // The raw facts behind the number, persisted next to the sub-scores so the
  // dashboard can explain the score in dollars (lib/health-score
  // ScoreExplanation). Rows written before this shipped simply lack `inputs`
  // — readers treat it as optional.
  const explanation: ScoreExplanation = {
    v: 1,
    windowDays:  window.windowDays,
    windowStart: window.windowStart,
    windowEnd:   window.windowEnd,
    basis:       window.basis,
    spentCents,
    budgetCents:   windowBudgetCents,
    takeHomeCents: windowTakeHomeCents,
    pretaxCents:   windowPretax401k + windowPretaxMatch + windowPretaxHsa,
    savingsRatePct,
    topCategories: topCategories.map((c) => ({
      name: c.name, spentCents: c.spent, budgetedCents: c.budgeted,
    })),
    topTransactions: (topTxnRes.results ?? []).map((t) => ({
      date:         t.date,
      label:        t.label ?? "Transaction",
      amountCents:  t.amount_cents,
      categoryName: categoryName(t.category_id),
    })),
    method: methodSlug,
    ...(pyfInput ? { pyfTransferStatus: pyfInput.transferStatus } : {}),
    loggedIn,
    manualAction,
  };

  // Narrative is generated lazily on first dashboard read
  // (/api/health-score/latest → lib/ai/health-narrative.ts), NOT here — most
  // scored users never open the dashboard in a given week, so generating a
  // sentence for all of them eagerly was the bulk of this cron's AI cost.
  // Store NULL; the read path fills it in and persists it back on first view.
  // On conflict a narrative is kept ONLY while the score is unchanged — a
  // re-run that lands a different number nulls it so the next view
  // regenerates against the new score. A persisted sentence must never
  // describe a score the row no longer holds (the 2026-07-13 "score 47,
  // narrative says you crushed it" report).
  await env.DB_CORE
    .prepare(
      `INSERT INTO budget_health_scores (id, user_id, score, score_date, components, narrative)
       VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT (user_id, score_date) DO UPDATE SET
         narrative  = CASE WHEN budget_health_scores.score = excluded.score
                           THEN budget_health_scores.narrative ELSE NULL END,
         score      = excluded.score,
         components = excluded.components`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      score,
      scoreDate,
      JSON.stringify({ ...components, inputs: explanation }),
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
