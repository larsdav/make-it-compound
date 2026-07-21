/**
 * Shared prompt fragments + model plumbing for the method-aware summary
 * generators. Each method keeps its OWN prompt template file (CLAUDE.md
 * rule — no mega-prompt that branches); what lives here is the plumbing
 * every template needs: dollar formatting, month bounds, model invocation
 * behind the global AI budget breaker, and tolerant JSON extraction.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { withAiBudget } from "@/lib/ai/budget";
import { aiResponseText } from "@/lib/ai/response-text";
import type { InsightInput } from "@/lib/ai/insights";

export const FAST_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export function fmtUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function monthStartUtc(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

/**
 * Shared "- Top spending / Online vs. in-store" context lines, so each
 * method's template doesn't re-derive the same two fields from InsightInput.
 * channelBreakdown is a trailing optional line — absent whenever there's no
 * channel data yet (manual-only accounts, pre-migration-0140 syncs).
 */
export function topCatsLine(input: InsightInput): string {
  return (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";
}

export function channelBreakdownLine(input: InsightInput): string {
  return input.channelBreakdown
    ? `\n- Online vs. in-store: $${Math.round(input.channelBreakdown.onlineDollars)} online, $${Math.round(input.channelBreakdown.inStoreDollars)} in-store`
    : "";
}

/** First JSON object in a model response, or null. */
export function extractJsonObject(text: string): unknown | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]) as unknown; } catch { return null; }
}

/**
 * Current-month spend by category for one client, formatted as prompt lines
 * (top 8 categories). Shared by every method's session prep — the
 * method-specific context is layered on top by each template.
 */
export async function gatherSpendLines(
  env: CompoundEnv,
  clientId: string,
  monthStart: string,
): Promise<string> {
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers([clientId], env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  const [spendByCat, categories] = await Promise.all([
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
  ]);

  const nameById = new Map((categories.results ?? []).map((c) => [c.id, c.name]));
  return (spendByCat.results ?? [])
    .map((r) => `  - ${r.category_id ? nameById.get(r.category_id) ?? "Uncategorized" : "Uncategorized"}: ${fmtUsd(r.spent)} (${r.n} transactions)`)
    .join("\n") || "  - no transactions yet this month";
}

/**
 * One fast-model call behind the global AI budget breaker. Returns the
 * text response normalized via aiResponseText ("" when over budget or
 * empty; runtime-pre-parsed JSON re-serialized) — the caller parses/falls
 * back. `gatewayCacheTtl` 0 disables AI Gateway response caching.
 */
export async function runFastModel(
  env: CompoundEnv,
  operation: string,
  prompt: string,
  maxTokens: number,
  gatewayCacheTtl: number,
): Promise<string> {
  const out = await withAiBudget(
    env,
    operation,
    () => env.AI.run(FAST_MODEL, {
      messages:   [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
    }, aiRunGatewayOpts(operation, gatewayCacheTtl)) as Promise<{ response?: unknown }>,
    () => ({ response: "" }),
  );
  return aiResponseText(out).trim();
}
