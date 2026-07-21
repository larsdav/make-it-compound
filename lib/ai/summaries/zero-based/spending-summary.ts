/**
 * Zero-based spending summary — the weekly dashboard insight, framed against
 * the user's envelope categories (which are over, which have room).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { householdZeroBasedSpend, dbListZeroBasedCategories } from "@/lib/budget-methods/zero-based/setup";
import type { InsightInput } from "@/lib/ai/insights";
import { fmtUsd, monthStartUtc, runFastModel, channelBreakdownLine } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SpendingSummaryData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  userId: string,
  input: InsightInput,
): Promise<SpendingSummaryData | null> {
  const monthStart = monthStartUtc();
  const [categories, spend] = await Promise.all([
    dbListZeroBasedCategories(env.DB_CORE, userId),
    householdZeroBasedSpend(env, userId, monthStart),
  ]);
  if (categories.length === 0) return null;

  const over = categories
    .map((c) => ({ name: c.name, delta: (spend.spentByCategory.get(c.id) ?? 0) - c.monthlyBudgetCents }))
    .filter((c) => c.delta > 0)
    .sort((a, b) => b.delta - a.delta);
  const overLine = over.length > 0
    ? `${over.length} categories over budget, led by ${over[0]!.name} (+${fmtUsd(over[0]!.delta)})`
    : "every category within budget so far";
  const topCats = (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";
  const channelLine = channelBreakdownLine(input);

  const prompt = `You are a friendly financial data observer speaking directly to the user, who budgets zero-based (every dollar of income assigned to a category). Write TWO observation sentences (no markdown, no bullets, no preamble): the first notes which budget categories stand out this month with a dollar figure, the second adds a related pattern. Address the user in the second person ("you"/"your") — never the third person. Be specific with numbers. Never give financial advice or tell the user what to do — only observe what the data shows. Do not mention day-to-day/fixed/savings buckets or needs/wants percentages — those belong to other budgeting frameworks.

User context:
- Category status this month: ${overLine}
- Top spending last 30 days: ${topCats}${channelLine}`;

  const text = await runFastModel(env, "spending_summary", prompt, 160, 60 * 60 * 24 * 7);
  if (!text) return null;
  return { insight: text, insightType: "spending" };
}
