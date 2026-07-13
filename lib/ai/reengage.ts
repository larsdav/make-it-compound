/**
 * AI-personalised re-engagement email generator.
 *
 * Pulls real spending signals from D1 and feeds them to the model so the
 * subject + preview line reference something the user actually cares about.
 * Generic "we miss you" emails convert poorly; personalised financial
 * nudges convert. This directly impacts how many Plaid Items stay
 * revenue-positive.
 *
 * Run from the email queue consumer when processing a `reengage` job.
 * Caches the generated copy per-user per-week so repeated runs don't
 * regenerate from scratch.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.reengage" });
import { getHouseholdReadScope, householdScopeSql, sharedResourceWhere, getHouseholdKey } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";
import { aiResponseText } from "./response-text";

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

function currentWeekKey(d = new Date()): string {
  // ISO week-of-year (good enough for cache eviction granularity).
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const diff = (d.getTime() - start.getTime()) / 86_400_000;
  const week = Math.floor((diff + start.getUTCDay()) / 7);
  return `${d.getUTCFullYear()}-W${week.toString().padStart(2, "0")}`;
}

export interface ReengageCopy {
  subject: string;
  previewText: string;
  bodyHeadline: string;
}

interface UserSnapshot {
  topCategory: { name: string; amountCents: number } | null;
  unusualSpend: { category: string; percentChange: number } | null;
  budgetStatus: { overCount: number } | null;
}

/**
 * Pull the bare-minimum financial snapshot from D1. Each query is bounded
 * to the current month and returns at most a handful of rows.
 */
async function snapshot(userId: string, env: CompoundEnv): Promise<UserSnapshot> {
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const monthEnd = new Date(now.getUTCFullYear(), now.getUTCMonth() + 1, 0).toISOString().slice(0, 10);

  try {
    // Household-aware: reflect the whole family's spending in the
    // re-engagement context so a member coming back sees the full picture.
    const scope = await getHouseholdReadScope(userId, env);
    const txnSc = householdScopeSql(scope, "user_id");
    const { householdId } = await getHouseholdKey(userId, env);
    const budgetSc = sharedResourceWhere(householdId, userId);
    // Household transfer+reward exclusion (canonical helper) — matches the
    // household-scoped spend reads below.
    const xSc = await cashflowExclusionClauseForUsers(scope.userIds, env);

    // Top spending category this month. Grouped by category_id (FK to
    // categories) — the legacy `category` text column on transactions is
    // a stale AI-derived guess that diverges from the user's real
    // category once they correct it. Joining gives us the canonical name.
    const topRow = await ledgerForUser(userId, env)
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS total_cents
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?
           AND amount_cents > 0 AND category_id IS NOT NULL${xSc.sql}
         GROUP BY category_id
         ORDER BY total_cents DESC
         LIMIT 1`,
      )
      .bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds)
      .first<{ category_id: string; total_cents: number }>();
    const topCategoryName = topRow?.category_id
      ? (await env.DB_CORE
          .prepare("SELECT name FROM categories WHERE id = ? LIMIT 1")
          .bind(topRow.category_id)
          .first<{ name: string }>())?.name ?? null
      : null;

    // How many household budgets are over for the current month.
    const budgets = await env.DB_CORE
      .prepare(`SELECT category_id, SUM(amount_cents) AS amount_cents
                FROM budgets WHERE ${budgetSc.sql} AND month = ?
                GROUP BY category_id`)
      .bind(...budgetSc.binds, monthStart)
      .all<{ category_id: string; amount_cents: number }>();
    const budgetRows = budgets.results ?? [];
    let overCount = 0;
    if (budgetRows.length > 0) {
      // One grouped query for every category's month spend, then compare in
      // memory — replaces the per-budget-category spend query (the old N+1).
      const spendRes = await ledgerForUser(userId, env)
        .prepare(
          `SELECT category_id, COALESCE(SUM(amount_cents), 0) AS spent
           FROM transactions
           WHERE ${txnSc.whereClause} AND date >= ? AND date <= ?
             AND amount_cents > 0${xSc.sql}
           GROUP BY category_id`,
        )
        .bind(...txnSc.binds, monthStart, monthEnd, ...xSc.binds)
        .all<{ category_id: string; spent: number }>();
      const spentByCat = new Map<string, number>();
      for (const r of spendRes.results ?? []) spentByCat.set(r.category_id, r.spent);
      for (const b of budgetRows) {
        if ((spentByCat.get(b.category_id) ?? 0) > b.amount_cents) overCount++;
      }
    }

    return {
      topCategory: topCategoryName
        ? { name: topCategoryName, amountCents: topRow!.total_cents }
        : null,
      // unusualSpend left null for now — needs prior-month comparison
      // already implemented in spending-summary.ts; punt for first cut.
      unusualSpend: null,
      budgetStatus: { overCount },
    };
  } catch (err) {
    log.error("snapshot_failed", { userId, err });
    return { topCategory: null, unusualSpend: null, budgetStatus: null };
  }
}

/** Neutral copy — the no-AI path (no spending context, model failure, or AI opt-out). */
export const REENGAGE_FALLBACK: ReengageCopy = {
  subject: "Your budget update is waiting",
  previewText: "See what changed in your finances",
  bodyHeadline: "Your spending insights are ready",
};
const FALLBACK = REENGAGE_FALLBACK;

export async function generateReengagementEmail(
  userId: string,
  env: CompoundEnv,
): Promise<ReengageCopy> {
  const cacheKey = `ai:reengage:${userId}:${currentWeekKey()}`;
  const cached = await env.KV_CACHE.get<ReengageCopy>(cacheKey, "json");
  if (cached) return cached;

  const snap = await snapshot(userId, env);
  const contextParts: string[] = [];
  if (snap.topCategory) {
    contextParts.push(
      `Top spending category: ${snap.topCategory.name} ($${(snap.topCategory.amountCents / 100).toFixed(0)})`,
    );
  }
  if (snap.budgetStatus && snap.budgetStatus.overCount > 0) {
    contextParts.push(`${snap.budgetStatus.overCount} budget categories are over limit`);
  }
  if (contextParts.length === 0) return FALLBACK;

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. Use their real financial data so it feels personal. Address the reader directly in the second person ("you"/"your") in all copy — never the third person ("they"/"their").

User's financial snapshot:
${contextParts.join("\n")}

Return JSON ONLY (no prose):
{"subject": "max 9 words, no emoji, specific", "previewText": "max 12 words", "bodyHeadline": "max 12 words"}`;

  try {
    // Budget guard: when exhausted, return JSON of the deterministic
    // FALLBACK so the parse path below converges on it without a model call.
    const out = await withAiBudget(
      env,
      "reengage",
      () => env.AI.run(MODEL, {
        messages: [{ role: "user", content: prompt }],
        max_tokens: 120,
      }, aiRunGatewayOpts("reengage", 60 * 60 * 24 * 7)) as Promise<{ response?: unknown }>,
      () => ({ response: JSON.stringify(FALLBACK) }),
    );
    const raw = aiResponseText(out);
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("no JSON in model output");
    const parsed = JSON.parse(match[0]) as Partial<ReengageCopy>;
    const result: ReengageCopy = {
      subject: parsed.subject?.trim() || FALLBACK.subject,
      previewText: parsed.previewText?.trim() || FALLBACK.previewText,
      bodyHeadline: parsed.bodyHeadline?.trim() || FALLBACK.bodyHeadline,
    };
    await env.KV_CACHE.put(cacheKey, JSON.stringify(result), { expirationTtl: 60 * 60 * 24 * 2 });
    return result;
  } catch {
    return FALLBACK;
  }
}
