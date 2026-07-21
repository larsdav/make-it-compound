/**
 * Custom-method spending summary — the weekly dashboard insight, framed as
 * progress against the coach-defined buckets, referenced by their actual
 * names. Buckets without context (no description/examples) are named but
 * never interpreted.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { buildCustomMonthSummary } from "@/lib/budget-methods/custom/summary";
import type { InsightInput } from "@/lib/ai/insights";
import { monthStartUtc, runFastModel, channelBreakdownLine } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SpendingSummaryData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  userId: string,
  input: InsightInput,
): Promise<SpendingSummaryData | null> {
  const summary = await buildCustomMonthSummary(env, userId, monthStartUtc());
  if (!summary) return null;

  const bucketLines = summary.buckets
    .filter((b) => !b.bucket.archived)
    .map((b) => {
      const target = b.targetCents !== null ? ` of a $${Math.round(b.targetCents / 100)} target` : " (no target)";
      const hint = b.bucket.description ? "" : " [no description — reference by name only, don't assume its meaning]";
      return `- ${b.bucket.name}: $${Math.round(b.actualCents / 100)}${target}${hint}`;
    })
    .join("\n");
  const topCats = (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";
  const channelLine = channelBreakdownLine(input);

  const prompt = `You are a friendly financial data observer speaking directly to the user, who budgets with "${summary.clientSetup.snapshot.name}" — a set of buckets their financial coach designed. Write TWO observation sentences (no markdown, no bullets, no preamble): the first notes how the buckets stand against their targets, naming at least one bucket by its EXACT name from the list below; the second adds a related pattern from the top categories. Address the user in the second person ("you"/"your") — never the third person. Be specific with numbers. Never give financial advice or tell the user what to do — only observe what the data shows. Never rename a bucket or guess what an unexplained bucket means. Do not mention needs/wants/savings splits, envelope budgets, or day-to-day/fixed/sinking-fund buckets — those belong to other budgeting frameworks.

User context (month to date):
${bucketLines}
- Top spending last 30 days: ${topCats}${channelLine}`;

  const text = await runFastModel(env, "spending_summary", prompt, 160, 60 * 60 * 24 * 7);
  if (!text) return null;
  return { insight: text, insightType: "spending" };
}
