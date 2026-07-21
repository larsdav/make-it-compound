/**
 * 50/30/20 spending summary — the weekly dashboard insight, framed as
 * balance across the three buckets vs the user's target percentages.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { householdFiftyThirtyTwentySpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import type { InsightInput } from "@/lib/ai/insights";
import { monthStartUtc, runFastModel, channelBreakdownLine } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SpendingSummaryData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  userId: string,
  input: InsightInput,
): Promise<SpendingSummaryData | null> {
  const monthStart = monthStartUtc();
  const [setup, spend] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, userId),
    householdFiftyThirtyTwentySpend(env, userId, monthStart),
  ]);
  if (!setup) return null;
  const income = setup.monthlyIncomeCents;
  const md = setup.fiftyThirtyTwentyData;

  const pctOf = (cents: number) =>
    income !== null && income > 0 ? Math.round((cents / income) * 100) : null;
  const bucketLine = (label: string, actual: number, targetPct: number) => {
    const p = pctOf(actual);
    return `${label}: ${p !== null ? `${p}%` : `$${Math.round(actual / 100)}`} of income vs a ${targetPct}% target`;
  };
  const topCats = (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";
  const channelLine = channelBreakdownLine(input);

  const prompt = `You are a friendly financial data observer speaking directly to the user, who budgets with a needs/wants/savings percentage split. Write TWO observation sentences (no markdown, no bullets, no preamble): the first notes how balanced the three buckets are against the targets with a percentage, the second adds a related pattern from the top categories. Address the user in the second person ("you"/"your") — never the third person. Be specific with numbers. Never give financial advice or tell the user what to do — only observe what the data shows. Do not mention per-category envelope budgets or day-to-day/fixed/sinking-fund buckets — those belong to other budgeting frameworks.

User context (month to date):
- ${bucketLine("Needs", spend.spentByBucket.needs, md.needs_target_pct)}
- ${bucketLine("Wants", spend.spentByBucket.wants, md.wants_target_pct)}
- ${bucketLine("Savings & debt", spend.spentByBucket.savings, md.savings_target_pct)}
- Top spending last 30 days: ${topCats}${channelLine}`;

  const text = await runFastModel(env, "spending_summary", prompt, 160, 60 * 60 * 24 * 7);
  if (!text) return null;
  return { insight: text, insightType: "spending" };
}
