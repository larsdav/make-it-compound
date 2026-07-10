/**
 * Pre-session brief builder — shared by:
 *   • GET /api/coach/clients/[clientId]/session-brief  (interactive)
 *   • runMeetingCadenceCron                            (24h-ahead email)
 *
 * Extracted so the cron can render brief content directly without going
 * through HTTP auth + the rate-limited route.
 */

import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { getHouseholdScoreHistory } from "@/lib/health-score-read";
import { resolveGoalCurrentCents } from "@/lib/goals";
import { buildClientBudgetSummaries } from "@/lib/budget-methods/coach-summary";
import type { ClientBudgetSummaryResponse } from "@/schemas/api/responses";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { withAiBudget } from "@/lib/ai/budget";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { AI_MODELS } from "@/lib/ai/models";

const MODEL = AI_MODELS.reasoning;

export interface Brief {
  lastSessionDate:      string | null;
  daysSinceLastSession: number | null;
  budgetHealthScore:    number | null;
  budgetHealthDelta:    number | null;
  topInsight:           string;
  categoryAlerts:       Array<{ category: string; status: "over" | "under"; percentDiff: number }>;
  goalProgress:         Array<{ title: string; currentAmount: number; targetAmount: number; percentComplete: number }>;
  recentWins:           string[];
  suggestedTopics:      string[];
}

/** gpt-oss-120b answers in the OpenAI chat-completions shape (choices[].message.content),
 *  unlike the llama family's { response }. */
type ReasoningModelOutput = {
  choices?: Array<{ message?: { content?: string | null } }>;
};

async function suggestedTopics(env: CompoundEnv, brief: Omit<Brief, "suggestedTopics">): Promise<string[]> {
  const alerts = brief.categoryAlerts.length
    ? brief.categoryAlerts.map((a) => `  - ${a.category}: ${a.status} budget by ${a.percentDiff}%`).join("\n")
    : "  - none";
  const goals = brief.goalProgress.length
    ? brief.goalProgress.map((g) => `  - ${g.title}: ${g.percentComplete}% complete`).join("\n")
    : "  - none";
  const wins = brief.recentWins.length
    ? brief.recentWins.map((w) => `  - ${w}`).join("\n")
    : "  - none";

  const prompt = `You are preparing a financial coach for an upcoming session with their client. Here is the client's current financial picture:

- Budget health score: ${brief.budgetHealthScore ?? "unknown"}${brief.budgetHealthDelta !== null ? ` (${brief.budgetHealthDelta >= 0 ? "+" : ""}${brief.budgetHealthDelta} vs last week)` : ""}
- Last session: ${brief.daysSinceLastSession !== null ? `${brief.daysSinceLastSession} days ago` : "this is the first session"}
- Budget category alerts this month:
${alerts}
- Active goal progress:
${goals}
- Recent wins:
${wins}

Write exactly 3 specific, open-ended coaching questions the coach should ask this client. Each question must be grounded in a concrete detail from the data above (name the category, goal, or win) — not generic advice. Favor questions that explore the why behind a number or build on a win. Return as a JSON array of strings only. No preamble, no markdown.`;

  try {
    const out = await withAiBudget(
      env,
      "session_brief",
      () => env.AI.run(MODEL, {
        // gpt-oss reasoning tokens count against max_tokens — a cap the
        // model can exhaust mid-reasoning returns null content and the
        // brief silently loses its suggested topics (same failure as Ask,
        // 2026-06-11). 1024 covers reasoning + the 3-question JSON array.
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 1024,
      }, aiRunGatewayOpts("session_brief", 60 * 60 * 4)) as Promise<ReasoningModelOutput>,
      () => ({ choices: [] }),
    );
    const text = (out.choices?.[0]?.message?.content ?? "").trim();
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return [];
    const arr = JSON.parse(match[0]);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === "string").slice(0, 3);
  } catch {
    return [];
  }
}

type CategoryAlert = { category: string; status: "over" | "under"; percentDiff: number };

/**
 * Derive over/under alerts from the per-method budget rollup (the same one the
 * coach roster uses) for clients who don't populate the legacy `budgets` table.
 * Without this a method client's brief showed an EMPTY alert list → the
 * topInsight read "No major budget deviations — a steady week" even when they
 * were over their envelopes / zero-based groups. Plan Ahead / classic clients
 * keep the `budgets`-table path (this is only consulted when that yields none).
 */
function methodCategoryAlerts(summary: ClientBudgetSummaryResponse): CategoryAlert[] {
  const out: CategoryAlert[] = [];
  const push = (category: string, spent: number, target: number) => {
    if (target <= 0) return;
    const pct = Math.round(((spent - target) / target) * 100);
    out.push({ category, status: spent > target ? "over" : "under", percentDiff: Math.abs(pct) });
  };

  if (summary.zeroBased) {
    for (const g of summary.zeroBased.topGroups) push(g.group, g.spentCents, g.budgetCents);
  }
  if (summary.envelope) {
    for (const e of summary.envelope.topEnvelopes) push(e.name, e.spentCents, e.availableCents);
  }
  if (summary.planAhead) {
    push("Day-to-day", summary.planAhead.daytodayActualCents, summary.planAhead.daytodayBudgetCents);
  }
  if (summary.payYourselfFirst && summary.payYourselfFirst.availableToSpendCents > 0) {
    push("Available to spend", summary.payYourselfFirst.spentThisMonthCents, summary.payYourselfFirst.availableToSpendCents);
  }
  const off = summary.custom?.mostOffTargetBucket;
  if (off && off.deltaPct !== null) {
    out.push({ category: off.name, status: off.deltaCents > 0 ? "over" : "under", percentDiff: Math.abs(off.deltaPct) });
  }
  if (summary.fiftyThirtyTwenty) {
    const f = summary.fiftyThirtyTwenty;
    const buckets: Array<[string, number | null, number]> = [
      ["Needs", f.needsActualPct, f.needsTargetPct],
      ["Wants", f.wantsActualPct, f.wantsTargetPct],
      ["Savings", f.savingsActualPct, f.savingsTargetPct],
    ];
    for (const [name, actual, target] of buckets) {
      if (actual === null) continue;
      const diff = actual - target;
      if (Math.abs(diff) < 5) continue; // only flag a meaningful deviation
      out.push({ category: name, status: diff > 0 ? "over" : "under", percentDiff: Math.abs(diff) });
    }
  }
  return out.sort((a, b) => b.percentDiff - a.percentDiff).slice(0, 3);
}

export async function buildSessionBrief(clientId: string, env: CompoundEnv): Promise<Brief> {
  const lastNote = await env.DB_SESSIONS
    .prepare(
      `SELECT created_at FROM session_notes
       WHERE client_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(clientId)
    .first<{ created_at: string }>();
  const lastSessionDate = lastNote?.created_at ?? null;
  const daysSinceLastSession = lastSessionDate
    ? Math.floor((Date.now() - new Date(lastSessionDate).getTime()) / 86_400_000)
    : null;

  // Household-deduped via the shared resolver — a household-covered client
  // (no rows of their own) shows the household's score here instead of
  // "unknown", and the delta is week-over-week, matching every consumer
  // surface (lib/health-score-read).
  const scoreRows = await getHouseholdScoreHistory(clientId, env, 2);
  const latestScore = scoreRows[0]?.score ?? null;
  const prevScore   = scoreRows[1]?.score ?? null;
  const budgetHealthDelta = (latestScore !== null && prevScore !== null) ? latestScore - prevScore : null;

  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1))
    .toISOString().slice(0, 10);
  const transferIds = await getTransferCategoryIds(clientId, env);
  const xSc = transferExclusionClause(transferIds);
  const spend = await ledgerForUser(clientId, env)
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent
       FROM transactions
       WHERE user_id = ? AND date >= ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id`,
    )
    .bind(clientId, monthStart, ...xSc.binds)
    .all<{ category_id: string | null; spent: number }>();
  const spentByCat = new Map<string, number>();
  for (const r of spend.results ?? []) if (r.category_id) spentByCat.set(r.category_id, r.spent);

  const budgets = await env.DB_CORE
    .prepare(
      `SELECT b.category_id, b.amount_cents, c.name
       FROM budgets b JOIN categories c ON c.id = b.category_id
       WHERE b.user_id = ?`,
    )
    .bind(clientId)
    .all<{ category_id: string; amount_cents: number; name: string }>();

  const categoryAlerts = (budgets.results ?? [])
    .map((b) => {
      const spent    = spentByCat.get(b.category_id) ?? 0;
      const budgeted = b.amount_cents;
      if (budgeted <= 0) return null;
      const pct = Math.round(((spent - budgeted) / budgeted) * 100);
      return {
        category:    b.name,
        status:      (spent > budgeted ? "over" : "under") as "over" | "under",
        percentDiff: Math.abs(pct),
      };
    })
    .filter((x): x is { category: string; status: "over" | "under"; percentDiff: number } => !!x)
    .sort((a, b) => b.percentDiff - a.percentDiff)
    .slice(0, 3);

  const goals = await env.DB_CORE
    .prepare(
      `SELECT g.name, g.current_amount_cents, g.target_amount_cents,
              g.account_id, g.starting_balance_cents,
              a.current_balance_cents AS account_balance_cents
       FROM goals g
       LEFT JOIN accounts a ON a.id = g.account_id
       WHERE g.user_id = ? AND g.status = 'active' AND g.archived_at IS NULL
       ORDER BY g.created_at DESC LIMIT 5`,
    )
    .bind(clientId)
    .all<{ name: string; current_amount_cents: number; target_amount_cents: number; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>();
  const goalProgress = (goals.results ?? []).map((g) => {
    const currentAmount = resolveGoalCurrentCents({
      accountId:            g.account_id,
      startingBalanceCents: g.starting_balance_cents,
      accountBalanceCents:  g.account_balance_cents,
      currentAmountCents:   g.current_amount_cents,
    });
    return {
      title:           g.name,
      currentAmount,
      targetAmount:    g.target_amount_cents,
      percentComplete: g.target_amount_cents > 0
        ? Math.min(Math.round((currentAmount / g.target_amount_cents) * 100), 100)
        : 0,
    };
  });

  const wins = await env.DB_CORE
    .prepare(
      `SELECT win_narrative FROM weekly_wins
       WHERE user_id = ? ORDER BY week_start DESC LIMIT 2`,
    )
    .bind(clientId)
    .all<{ win_narrative: string }>();
  const recentWins = (wins.results ?? []).map((w) => w.win_narrative);

  // Method clients have no `budgets` rows, so categoryAlerts is empty above —
  // fall back to the per-method rollup so the brief reflects how they're
  // tracking on THEIR method (not a budget they don't use). Best-effort.
  let alertsForBrief = categoryAlerts;
  if (alertsForBrief.length === 0) {
    try {
      const summary = (await buildClientBudgetSummaries([clientId], env)).get(clientId)?.summary;
      if (summary) alertsForBrief = methodCategoryAlerts(summary);
    } catch { /* keep the empty legacy list */ }
  }

  const top = alertsForBrief[0];
  const topInsight = top
    ? `${top.category} is ${top.status === "over" ? "over" : "under"} budget by ${top.percentDiff}% this month.`
    : "No major budget deviations this month — a steady week.";

  const partial: Omit<Brief, "suggestedTopics"> = {
    lastSessionDate,
    daysSinceLastSession,
    budgetHealthScore: latestScore,
    budgetHealthDelta,
    topInsight,
    categoryAlerts: alertsForBrief,
    goalProgress,
    recentWins,
  };

  // AI opt-out gates on the CLIENT whose data the prompt would carry — the
  // brief still renders, without the AI question suggestions.
  const suggested = (await isAiOptedOut(clientId, env)) ? [] : await suggestedTopics(env, partial);
  return { ...partial, suggestedTopics: suggested };
}

export function renderBriefHtml(brief: Brief): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
     .replace(/"/g, "&quot;").replace(/'/g, "&#039;");

  const fmtCents = (c: number) => `$${(c / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

  const score = brief.budgetHealthScore !== null
    ? `<p><strong>Budget health:</strong> ${brief.budgetHealthScore}${
        brief.budgetHealthDelta !== null
          ? ` (${brief.budgetHealthDelta >= 0 ? "+" : ""}${brief.budgetHealthDelta} vs last week)`
          : ""
      }</p>`
    : "";

  const alerts = brief.categoryAlerts.length
    ? `<p><strong>Category alerts:</strong></p><ul>${
        brief.categoryAlerts.map((a) =>
          `<li>${esc(a.category)} — ${a.status} budget by ${a.percentDiff}%</li>`,
        ).join("")
      }</ul>`
    : "";

  const goals = brief.goalProgress.length
    ? `<p><strong>Goal progress:</strong></p><ul>${
        brief.goalProgress.map((g) =>
          `<li>${esc(g.title)} — ${fmtCents(g.currentAmount)} / ${fmtCents(g.targetAmount)} (${g.percentComplete}%)</li>`,
        ).join("")
      }</ul>`
    : "";

  const wins = brief.recentWins.length
    ? `<p><strong>Recent wins:</strong></p><ul>${
        brief.recentWins.map((w) => `<li>${esc(w)}</li>`).join("")
      }</ul>`
    : "";

  const topics = brief.suggestedTopics.length
    ? `<p><strong>Suggested topics:</strong></p><ol>${
        brief.suggestedTopics.map((t) => `<li>${esc(t)}</li>`).join("")
      }</ol>`
    : "";

  const lastSession = brief.daysSinceLastSession !== null
    ? `<p style="color:#666;font-size:13px;">Last session: ${brief.daysSinceLastSession} days ago</p>`
    : `<p style="color:#666;font-size:13px;">First session with this client.</p>`;

  return `
    <p><strong>${esc(brief.topInsight)}</strong></p>
    ${score}
    ${alerts}
    ${goals}
    ${wins}
    ${topics}
    ${lastSession}
  `;
}
