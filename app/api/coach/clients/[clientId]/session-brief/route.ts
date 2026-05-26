/**
 * GET /api/coach/clients/[clientId]/session-brief?refresh=1
 *
 * Generates (or returns the KV-cached) pre-session brief for the requested
 * client. Auth gate: caller must have an active coach_connections row for
 * this client, OR be an admin. 4-hour KV cache keyed by
 * `session_brief:{coachId}:{clientId}:{YYYY-MM-DD}` — the date is part of
 * the key so stale briefs never persist into the next day.
 *
 * Suggested-topics AI call is best-effort: parse failure → empty list,
 * the rest of the brief still renders.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, rateLimited } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import type { Ai } from "@cloudflare/workers-types";

const CACHE_TTL_SECONDS = 4 * 60 * 60;
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

interface Brief {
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

interface BriefPayload {
  generatedAt: string;
  fromCache:   boolean;
  brief:       Brief;
}

async function suggestedTopics(ai: Ai, brief: Omit<Brief, "suggestedTopics">): Promise<string[]> {
  const prompt = `Given this client's financial situation:
- Budget health score: ${brief.budgetHealthScore ?? "unknown"} (${brief.budgetHealthDelta ?? "no"} delta from last week)
- Biggest category concern: ${brief.categoryAlerts[0]?.category ?? "none"}
- Active goals: ${brief.goalProgress.map((g) => g.title).join(", ") || "none"}
- Last session: ${brief.daysSinceLastSession ?? "first"} days ago
- Recent win: ${brief.recentWins[0] ?? "none"}

Generate exactly 3 coaching conversation starter questions. Return as a JSON array of strings only. No preamble, no markdown.`;

  try {
    const out = (await ai.run(MODEL, {
      messages:   [{ role: "user", content: prompt }],
      max_tokens: 220,
    })) as { response?: string };
    const text = (out.response ?? "").trim();
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return [];
    const arr = JSON.parse(match[0]);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === "string").slice(0, 3);
  } catch {
    return [];
  }
}

async function buildBrief(clientId: string, env: Awaited<ReturnType<typeof getEnvAsync>>): Promise<Brief> {
  // 1. Last session (compound-sessions)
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

  // 2. Latest health score + delta
  const scores = await env.DB_CORE
    .prepare(
      `SELECT score FROM budget_health_scores
       WHERE user_id = ? ORDER BY score_date DESC LIMIT 2`,
    )
    .bind(clientId)
    .all<{ score: number }>();
  const latestScore = scores.results?.[0]?.score ?? null;
  const prevScore   = scores.results?.[1]?.score ?? null;
  const budgetHealthDelta = (latestScore !== null && prevScore !== null) ? latestScore - prevScore : null;

  // 3. Category alerts — top 3 by absolute deviation from budget this month.
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1))
    .toISOString().slice(0, 10);
  const transferIds = await getTransferCategoryIds(clientId, env);
  const xSc = transferExclusionClause(transferIds);
  const spend = await env.DB_LEDGER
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

  // 4. Active goals
  const goals = await env.DB_CORE
    .prepare(
      `SELECT name, current_amount_cents, target_amount_cents
       FROM goals WHERE user_id = ? AND status = 'active' AND archived_at IS NULL
       ORDER BY created_at DESC LIMIT 5`,
    )
    .bind(clientId)
    .all<{ name: string; current_amount_cents: number; target_amount_cents: number }>();
  const goalProgress = (goals.results ?? []).map((g) => ({
    title:           g.name,
    currentAmount:   g.current_amount_cents,
    targetAmount:    g.target_amount_cents,
    percentComplete: g.target_amount_cents > 0
      ? Math.min(Math.round((g.current_amount_cents / g.target_amount_cents) * 100), 100)
      : 0,
  }));

  // 5. Recent wins
  const wins = await env.DB_CORE
    .prepare(
      `SELECT win_narrative FROM weekly_wins
       WHERE user_id = ? ORDER BY week_start DESC LIMIT 2`,
    )
    .bind(clientId)
    .all<{ win_narrative: string }>();
  const recentWins = (wins.results ?? []).map((w) => w.win_narrative);

  // 6. Top insight: lead with the biggest category alert if any, else a generic line.
  const top = categoryAlerts[0];
  const topInsight = top
    ? `${top.category} is ${top.status === "over" ? "over" : "under"} budget by ${top.percentDiff}% this month.`
    : "No major budget deviations this month — a steady week.";

  const partial: Omit<Brief, "suggestedTopics"> = {
    lastSessionDate,
    daysSinceLastSession,
    budgetHealthScore: latestScore,
    budgetHealthDelta,
    topInsight,
    categoryAlerts,
    goalProgress,
    recentWins,
  };

  return { ...partial, suggestedTopics: await suggestedTopics(env.AI, partial) };
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;

  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok) return notFound();

  // Per-(coach, client) limit. The 4h KV cache means cold-loads dominate,
  // but `?refresh=1` bypasses it and runs a fresh Workers AI call. Cap
  // refresh spam at 10/min per coach-client pair.
  const rl = rateLimit(`session-brief:${user.id}:${clientId}`, 10, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const env = await getEnvAsync();
  const date = new Date().toISOString().slice(0, 10);
  const cacheKey = `session_brief:${user.id}:${clientId}:${date}`;
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";

  if (!refresh) {
    const cached = await env.KV_CACHE.get(cacheKey);
    if (cached) {
      void logCoachAccess({ coachId: user.id, customerId: clientId, action: "client.view", isAdmin: access.isAdminBypass }).catch(() => undefined);
      return NextResponse.json({ ...(JSON.parse(cached) as BriefPayload), fromCache: true });
    }
  }

  const brief = await buildBrief(clientId, env);
  const payload: BriefPayload = {
    generatedAt: new Date().toISOString(),
    fromCache:   false,
    brief,
  };
  await env.KV_CACHE.put(cacheKey, JSON.stringify(payload), { expirationTtl: CACHE_TTL_SECONDS });

  void logCoachAccess({ coachId: user.id, customerId: clientId, action: "client.view", isAdmin: access.isAdminBypass }).catch(() => undefined);

  return NextResponse.json(payload);
}
