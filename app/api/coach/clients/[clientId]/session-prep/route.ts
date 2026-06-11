/**
 * POST /api/coach/clients/[clientId]/session-prep
 *
 * AI pre-session prep for one client — headline, talking points, suggested
 * questions, and wins, grounded in the client's current-month transactions,
 * their budget-method setup, and the coach's last session note. Rendered in
 * the dashboard slide-over (complements the structured session-brief route).
 *
 * Model: AI_MODELS.reasoning via Workers AI through the AI Gateway, behind
 * the global spend circuit breaker. Result cached in KV for 4 hours
 * (`session-prep:{clientId}:{YYYYMM}`) — the cache is shared across the
 * client's coaches-of-record (in practice one), keyed per month.
 *
 * Failure contract: when the model is unavailable / over budget / returns
 * unparseable output, responds 503 `{ code: 'ai_unavailable' }` and the UI
 * shows "Unable to generate prep" with a retry.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError, apiError } from "@/lib/api-error";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { listSessionNotes } from "@/lib/coach/session-notes";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { dbGetBudgetSetup, dbListSinkingFunds } from "@/lib/budget-methods/setup";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { withAiBudget } from "@/lib/ai/budget";
import { AI_MODELS } from "@/lib/ai/models";
import { logger } from "@/lib/log";
import type { CompoundEnv } from "@/lib/db/env";
import type { SessionPrepResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.session-prep" });

const CACHE_TTL_SECONDS = 4 * 60 * 60;

const prepSchema = z.object({
  headline:           z.string().min(1).max(300),
  talkingPoints:      z.array(z.string()).max(8),
  suggestedQuestions: z.array(z.string()).max(8),
  wins:               z.array(z.string()).max(8),
});

/** gpt-oss answers in the OpenAI chat-completions shape. */
type ReasoningModelOutput = {
  choices?: Array<{ message?: { content?: string | null } }>;
};

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const env = await getEnvAsync();
    const monthKey = new Date().toISOString().slice(0, 7).replace("-", "");
    const cacheKey = `session-prep:${clientId}:${monthKey}`;

    const cached = await env.KV_CACHE.get(cacheKey);
    if (cached) {
      try {
        const parsed = prepSchema.parse(JSON.parse(cached));
        const body: SessionPrepResponse = { ...parsed, fromCache: true };
        return NextResponse.json(body);
      } catch { /* stale/corrupt cache — fall through and regenerate */ }
    }

    const prep = await generatePrep(user.id, clientId, env);
    if (!prep) {
      return apiError(503, "Unable to generate prep", { code: "ai_unavailable" });
    }

    await env.KV_CACHE.put(cacheKey, JSON.stringify(prep), { expirationTtl: CACHE_TTL_SECONDS });
    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "session_prep.generated",
      metadata:   { route: "api/coach/clients/[clientId]/session-prep" },
    });

    const body: SessionPrepResponse = { ...prep, fromCache: false };
    return NextResponse.json(body);
  } catch (err) {
    log.error("prep_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}

async function generatePrep(
  coachId: string,
  clientId: string,
  env: CompoundEnv,
): Promise<z.infer<typeof prepSchema> | null> {
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers([clientId], env);
  const cashExcl = transferExclusionClause(excludedCatIds);

  const [spendByCat, categories, setup, sinkingFunds, notes] = await Promise.all([
    ledgerForUser(clientId, env)
      .prepare(
        `SELECT category_id, COALESCE(SUM(amount_cents),0) AS spent, COUNT(*) AS n
         FROM transactions
         WHERE user_id = ? AND date >= ? AND amount_cents > 0${cashExcl.sql}
         GROUP BY category_id ORDER BY spent DESC LIMIT 8`,
      )
      .bind(clientId, monthStart, ...cashExcl.binds)
      .all<{ category_id: string | null; spent: number; n: number }>(),
    env.DB_CORE
      .prepare("SELECT id, name FROM categories WHERE user_id = ?")
      .bind(clientId)
      .all<{ id: string; name: string }>(),
    dbGetBudgetSetup(env.DB_CORE, clientId),
    dbListSinkingFunds(env.DB_CORE, clientId),
    listSessionNotes(coachId, clientId, { limit: 1 }),
  ]);

  const nameById = new Map((categories.results ?? []).map((c) => [c.id, c.name]));
  const fmt = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

  const spendLines = (spendByCat.results ?? [])
    .map((r) => `  - ${r.category_id ? nameById.get(r.category_id) ?? "Uncategorized" : "Uncategorized"}: ${fmt(r.spent)} (${r.n} transactions)`)
    .join("\n") || "  - no transactions yet this month";

  let setupLines = "  - no budget setup on file";
  if (setup) {
    const md = setup.methodData;
    setupLines = [
      `  - setup ${setup.completedAt ? "complete" : "in progress"}`,
      `  - fixed bills total: ${fmt(md.fixed_total_cents)}/mo`,
      `  - day-to-day spending target: ${fmt(md.daytoday_budget_cents)}/mo`,
      `  - sinking-fund contributions: ${fmt(md.sinking_total_cents)}/mo`,
      setup.monthlyIncomeCents !== null ? `  - take-home income: ${fmt(setup.monthlyIncomeCents)}/mo` : null,
    ].filter((x): x is string => !!x).join("\n");
  }

  const fundLines = sinkingFunds.length
    ? sinkingFunds.map((f) => `  - ${f.name}: ${fmt(f.savedToDateCents)} saved of ${fmt(f.annualTargetCents)} target`).join("\n")
    : "  - none";

  const lastNote = notes[0]
    ? `Last session (${notes[0].session_date}): ${notes[0].note.slice(0, 800)}`
    : "This is the first session — no prior notes.";

  const prompt = `You are preparing a financial coach for an upcoming session with their client. Ground every item in a concrete detail from the data below — never generic advice.

Client's current-month spending by category:
${spendLines}

Budget setup:
${setupLines}

Savings funds:
${fundLines}

${lastNote}

Respond with ONLY a JSON object, no markdown, in exactly this shape:
{"headline": "<one-sentence summary of the client's month>", "talkingPoints": ["<3-4 specific discussion items>"], "suggestedQuestions": ["<3 open-ended coaching questions>"], "wins": ["<1-3 genuine wins worth celebrating, or [] if none>"]}`;

  const out = await withAiBudget(
    env,
    "session_prep",
    () => env.AI.run(AI_MODELS.reasoning, {
      messages:   [{ role: "user", content: prompt }],
      // Reasoning tokens count against max_tokens (same failure mode as the
      // session brief) — 1536 covers reasoning + the full JSON object.
      max_tokens: 1536,
    }, aiRunGatewayOpts("session_prep", 0)) as Promise<ReasoningModelOutput>,
    () => ({ choices: [] }),
  );

  const text = (out.choices?.[0]?.message?.content ?? "").trim();
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = prepSchema.safeParse(JSON.parse(match[0]));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
