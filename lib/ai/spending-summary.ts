/**
 * Workers AI spending summary.
 *
 * Generates a 2–3 sentence natural-language recap of a user's month-over-
 * month spending changes. Rendered on the dashboard above the cash-flow
 * chart. Regenerates at most once per day per user (KV cache).
 *
 * Never blocks page render — caller treats null as "fall back to numbers".
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.spending-summary" });

export interface SpendingByCategory {
  total: number; // dollars (not cents)
  byCategory: Record<string, number>;
}

export interface CategoryDelta {
  category: string;
  currentCents: number;
  prevCents: number;
  percentChange: number; // signed
  dollarChange: number;  // signed dollars
  direction: "up" | "down" | "flat";
}

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

function monthKey(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function computeCategoryDeltas(
  current: SpendingByCategory,
  previous: SpendingByCategory,
): CategoryDelta[] {
  const categories = new Set([
    ...Object.keys(current.byCategory),
    ...Object.keys(previous.byCategory),
  ]);
  const deltas: CategoryDelta[] = [];
  for (const c of categories) {
    const cur = current.byCategory[c] ?? 0;
    const prev = previous.byCategory[c] ?? 0;
    if (cur === 0 && prev === 0) continue;
    const change = cur - prev;
    const pct = prev > 0 ? Math.round((change / prev) * 100) : (cur > 0 ? 100 : 0);
    deltas.push({
      category: c,
      currentCents: Math.round(cur * 100),
      prevCents: Math.round(prev * 100),
      percentChange: pct,
      dollarChange: Math.round(change),
      direction: Math.abs(pct) < 5 ? "flat" : pct > 0 ? "up" : "down",
    });
  }
  // Most-changed first; tiebreak on absolute dollar move.
  return deltas.sort((a, b) =>
    Math.abs(b.percentChange) - Math.abs(a.percentChange) ||
    Math.abs(b.dollarChange) - Math.abs(a.dollarChange),
  );
}

/**
 * Generate the summary string. Returns null on AI failure — caller renders
 * raw numbers instead.
 */
export async function generateSpendingSummary(
  userId: string,
  current: SpendingByCategory,
  previous: SpendingByCategory,
  env: CompoundEnv,
): Promise<string | null> {
  const cacheKey = `ai:spending-summary:${userId}:${monthKey()}`;
  const cached = await env.KV_CACHE.get(cacheKey);
  if (cached) return cached;

  const top = computeCategoryDeltas(current, previous).slice(0, 4);
  if (top.length === 0) return null;

  const lines = top.map((d) => {
    const dollars = Math.abs(d.dollarChange).toLocaleString("en-US", {
      style: "currency", currency: "USD", maximumFractionDigits: 0,
    });
    const sign = d.dollarChange >= 0 ? "+" : "-";
    return `${d.category}: ${sign}${Math.abs(d.percentChange)}% (${sign}${dollars})`;
  });

  const prompt =
`You are a friendly assistant that summarizes personal spending data. In 2-3 sentences max, describe the spending changes below — report what the data shows. Be specific with numbers. Be encouraging but honest. Do not give financial advice, recommendations, or tell the user what to do — only observe the patterns. Do not use bullet points or markdown.

Changes vs last month:
${lines.join("\n")}

Total spend: $${current.total.toFixed(0)} this month vs $${previous.total.toFixed(0)} last month.`;

  try {
    const out = (await env.AI.run(MODEL, {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 150,
    }, aiRunGatewayOpts("spending_summary", 60 * 60 * 24 * 7))) as { response?: string };

    const summary = (out.response ?? "").trim();
    if (!summary) return null;

    await env.KV_CACHE.put(cacheKey, summary, { expirationTtl: 86400 });
    return summary;
  } catch (err) {
    log.error("ai_run_failed", { userId, model: MODEL, err });
    return null;
  }
}
