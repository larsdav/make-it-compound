/**
 * PYF spending summary — the weekly dashboard insight. Three things only:
 * did the savings transfer happen, where the month stands against the one
 * available-to-spend number, and any flagged transactions. No categories —
 * PYF has none, by design.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { InsightInput } from "@/lib/ai/insights";
import { fmtUsd, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SpendingSummaryData } from "@/lib/ai/summaries/shared/types";
import { loadPyfContext, transferLine } from "./context";

export async function generate(
  env: CompoundEnv,
  userId: string,
  _input: InsightInput,
): Promise<SpendingSummaryData | null> {
  const ctx = await loadPyfContext(env, userId);
  if (!ctx) return null;
  const md = ctx.setup.payYourselfFirstData;

  const flaggedLines = ctx.flagged.slice(0, 3)
    .map((f) => `${fmtUsd(f.amountCents)} at ${f.merchant} on ${f.date}`)
    .join("; ") || "none";

  const prompt = `You are a friendly financial data observer speaking directly to the user, who uses a pay-yourself-first approach: a fixed savings transfer comes out first, and the rest is theirs to spend with NO categories and NO tracking. Write TWO observation sentences (no markdown, no bullets, no preamble): the first acknowledges the savings transfer status and where they stand against their available-to-spend amount with specific numbers, the second adds a related observation (pace through the month, or a flagged transaction if there is one). Address the user in the second person ("you"/"your") — never the third person. Never give financial advice or tell the user what to do — only observe what the data shows. Never describe an undetected transfer as missing or skipped — say it isn't recorded yet. Do not mention categories, envelopes, buckets, or percentage splits — those belong to other budgeting frameworks.

User context (month to date):
- ${transferLine(ctx.transfer, fmtUsd(md.savings_target_cents))}
- Spent ${fmtUsd(ctx.activity.spentCents)} of ${fmtUsd(md.available_to_spend_cents)} available to spend
- Transactions they flagged to discuss with their coach: ${flaggedLines}`;

  const text = await runFastModel(env, "spending_summary", prompt, 160, 60 * 60 * 24 * 7);
  if (!text) return null;
  return { insight: text, insightType: "spending" };
}
