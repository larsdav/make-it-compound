/**
 * Workers AI teen-friendly budget summary.
 *
 * Rendered on /share/[shareId]?view=teen. Turns the family's budget
 * numbers into a one-sentence explanation a teenager can actually
 * understand ("Mom and Dad have spent about 60% of this month's
 * budget — most of it on food and gas, both pretty normal").
 *
 * KV-cached per (shareId, YYYY-MM) so teens hitting refresh don't
 * regenerate the model output, and so the cost is bounded at
 * one call per share-link per month.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { withAiBudget } from "./budget";
import { aiResponseText } from "./response-text";
import { isAiOptedOut } from "./opt-out";

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export interface TeenSummaryContext {
  ownerFirstName: string;
  currentMonth:   string;
  totalIncome:    number;
  totalSpent:     number;
  remaining:      number;
  topCategories:  Array<{ name: string; amount: number }>;
}

function monthKey(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function fallback(ctx: TeenSummaryContext): string {
  const pct = ctx.totalIncome > 0 ? Math.round((ctx.totalSpent / ctx.totalIncome) * 100) : 0;
  return `Your family has spent about ${pct}% of this month's budget — most of it on ${ctx.topCategories[0]?.name ?? "everyday stuff"}.`;
}

export async function generateTeenSummary(
  shareId: string,
  ownerId: string,
  ctx: TeenSummaryContext,
  env: CompoundEnv,
): Promise<string> {
  // AI opt-out gates on the link OWNER — it is their household's data.
  if (await isAiOptedOut(ownerId, env)) return fallback(ctx);

  const cacheKey = `ai:teen-summary:${shareId}:${monthKey()}`;
  const cached = await env.KV_CACHE.get(cacheKey);
  if (cached) return cached;

  const topLine = ctx.topCategories
    .slice(0, 3)
    .map((c) => `${c.name} $${Math.round(c.amount)}`)
    .join(", ");

  const prompt =
`A family budget app is showing a teenager how their household's money is doing this month. Write ONE friendly sentence (no markdown, no bullets, no preamble, no emoji) spoken directly to the teen — address them in the second person ("you"/"your family"), never the third person ("they"/"their") — that explains: income $${Math.round(ctx.totalIncome)}, spent $${Math.round(ctx.totalSpent)}, top categories: ${topLine}. Use everyday language a 14-year-old understands. Don't lecture.`;

  try {
    const out = await withAiBudget(
      env,
      "teen_summary",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 80,
      }, aiRunGatewayOpts("teen_summary", 60 * 60 * 24 * 30)) as Promise<{ response?: unknown }>,
      () => ({ response: fallback(ctx) }),
    );
    const text = aiResponseText(out).trim();
    const result = text || fallback(ctx);
    await env.KV_CACHE.put(cacheKey, result, { expirationTtl: 31 * 24 * 60 * 60 });
    return result;
  } catch {
    return fallback(ctx);
  }
}
