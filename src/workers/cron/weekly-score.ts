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
  fallbackNarrative,
  mondayOfWeek,
  narrativeBand,
  type ScoreInputs,
} from "@/lib/health-score";

interface WeeklyScoreEnv {
  DB_CORE:   D1Database;
  DB_LEDGER: D1Database;
  DB_AUDIT:  D1Database;
  AI:        Ai;
  KV_CACHE:  KVNamespace;
}

const MODEL = "@cf/mistral/mistral-7b-instruct-v0.1";
const BATCH_SIZE = 200;

async function generateNarrative(
  ai: Ai,
  score: number,
  cats: ScoreInputs["topCategories"],
): Promise<string> {
  const band = narrativeBand(score);
  const overCats = cats.filter((c) => c.budgeted > 0 && c.spent > c.budgeted).map((c) => c.name);
  const tone: Record<typeof band, string> = {
    excellent: "celebratory and brief",
    solid:     "encouraging but honest",
    mixed:     "balanced, mention the wins first",
    tough:     "kind, not preachy — frame next week as the move",
  };
  const prompt = `You are a friendly financial coach. Write ONE sentence (no markdown, no preamble, no bullets) summarizing this user's week. Score: ${score}/100. Tone: ${tone[band]}. Categories over budget: ${overCats.join(", ") || "none"}.`;

  try {
    const out = (await ai.run(MODEL, {
      messages:   [{ role: "user", content: prompt }],
      max_tokens: 100,
    })) as { response?: string };
    const text = (out.response ?? "").trim();
    return text || fallbackNarrative(score);
  } catch {
    return fallbackNarrative(score);
  }
}

async function scoreOneUser(
  userId:    string,
  scoreDate: string,
  env:       WeeklyScoreEnv,
): Promise<void> {
  const profile = await env.DB_CORE
    .prepare("SELECT monthly_income_cents FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ monthly_income_cents: number | null }>();
  const monthlyTakeHomeCents = profile?.monthly_income_cents ?? 0;

  // Spend in the prior 7-day window (UTC).
  const weekStart = new Date(scoreDate + "T00:00:00Z");
  const weekStartIso = new Date(weekStart.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);

  const spendRow = await env.DB_LEDGER
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
       FROM transactions
       WHERE user_id = ? AND date >= ? AND date < ? AND amount_cents > 0`,
    )
    .bind(userId, weekStartIso, scoreDate)
    .first<{ total_cents: number }>();
  const spentCents = spendRow?.total_cents ?? 0;

  // Weekly-pro-rated budget total + per-category top 3.
  const budgetsRes = await env.DB_CORE
    .prepare(
      `SELECT b.category_id, b.amount_cents, c.name
       FROM budgets b LEFT JOIN categories c ON c.id = b.category_id
       WHERE b.user_id = ?`,
    )
    .bind(userId)
    .all<{ category_id: string; amount_cents: number; name: string | null }>();
  const monthlyBudgeted = (budgetsRes.results ?? []).reduce((s, r) => s + r.amount_cents, 0);
  const budgetedCents = Math.round(monthlyBudgeted / 4);

  const catSpendRes = await env.DB_LEDGER
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent_cents
       FROM transactions
       WHERE user_id = ? AND date >= ? AND date < ? AND amount_cents > 0
       GROUP BY category_id
       ORDER BY spent_cents DESC
       LIMIT 3`,
    )
    .bind(userId, weekStartIso, scoreDate)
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

  // Engagement signal — any audit_log row this week.
  const auditRow = await env.DB_AUDIT
    .prepare(
      `SELECT action FROM audit_log
       WHERE user_id = ? AND created_at >= ?
       LIMIT 1`,
    )
    .bind(userId, new Date(weekStart.getTime() - 7 * 86_400_000).toISOString())
    .first<{ action: string }>();
  const loggedIn = !!auditRow;
  const manualAction = !!auditRow && !auditRow.action.startsWith("auth.");

  const { score, components } = computeHealthScore({
    monthlyTakeHomeCents,
    spentCents,
    budgetedCents,
    topCategories,
    loggedIn,
    manualAction,
  });

  const narrative = await generateNarrative(env.AI, score, topCategories);

  await env.DB_CORE
    .prepare(
      `INSERT INTO budget_health_scores (id, user_id, score, score_date, components, narrative)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, score_date) DO UPDATE SET
         score      = excluded.score,
         components = excluded.components,
         narrative  = excluded.narrative`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      score,
      scoreDate,
      JSON.stringify(components),
      narrative,
    )
    .run();
}

export async function runWeeklyScoreCron(env: WeeklyScoreEnv): Promise<void> {
  const scoreDate = mondayOfWeek();

  // Eligible: completed onboarding + active or trialing subscription.
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT p.id AS user_id
       FROM profiles p
       JOIN subscriptions s ON s.user_id = p.id
       WHERE p.onboarding_completed_at IS NOT NULL
         AND s.status IN ('active','trialing')
       LIMIT ?`,
    )
    .bind(BATCH_SIZE)
    .all<{ user_id: string }>();

  const userIds = (results ?? []).map((r) => r.user_id);

  for (const userId of userIds) {
    try {
      await scoreOneUser(userId, scoreDate, env);
    } catch (err) {
      console.error(
        `[weekly-score] user=${userId} failed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  console.log(`[weekly-score] scored ${userIds.length} users for week ${scoreDate}`);
}
