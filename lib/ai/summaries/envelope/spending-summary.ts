/**
 * Envelope spending summary — the weekly dashboard insight, framed against
 * the user's envelopes (which are running low or overdrawn, which carry a
 * surplus).
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  householdEnvelopeSpend,
  dbListEnvelopes,
  ensureEnvelopeMonth,
} from "@/lib/budget-methods/envelope/setup";
import type { InsightInput } from "@/lib/ai/insights";
import { fmtUsd, monthStartUtc, runFastModel, channelBreakdownLine } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SpendingSummaryData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  userId: string,
  input: InsightInput,
): Promise<SpendingSummaryData | null> {
  const monthStart = monthStartUtc();
  const [envelopes, spend] = await Promise.all([
    dbListEnvelopes(env.DB_CORE, userId),
    householdEnvelopeSpend(env, userId, monthStart),
  ]);
  if (envelopes.length === 0) return null;
  const { rows: ledger } = await ensureEnvelopeMonth(env.DB_CORE, env, userId, monthStart);
  const carryByEnvelope = new Map(ledger.map((r) => [r.envelopeId, r]));

  const overdrawn = envelopes
    .map((e) => {
      const l = carryByEnvelope.get(e.id);
      const available = (l?.fundedCents ?? e.monthlyFundingCents) + (l?.carryInCents ?? 0);
      return { name: e.name, delta: (spend.spentByEnvelope.get(e.id) ?? 0) - available };
    })
    .filter((e) => e.delta > 0)
    .sort((a, b) => b.delta - a.delta);
  const overLine = overdrawn.length > 0
    ? `${overdrawn.length} envelopes overdrawn, led by ${overdrawn[0]!.name} (−${fmtUsd(overdrawn[0]!.delta)})`
    : "every envelope still has money in it";
  const topCats = (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";
  const channelLine = channelBreakdownLine(input);

  const prompt = `You are a friendly financial data observer speaking directly to the user, who budgets with envelopes (a monthly amount funds each envelope, and leftover OR overspent balances carry into the next month). Write TWO observation sentences (no markdown, no bullets, no preamble): the first notes which envelopes stand out this month with a dollar figure, the second adds a related pattern. Address the user in the second person ("you"/"your") — never the third person. Be specific with numbers. Never give financial advice or tell the user what to do — only observe what the data shows. Do not mention day-to-day/fixed/savings buckets, needs/wants percentages, or "assigning every dollar" — those belong to other budgeting frameworks.

User context:
- Envelope status this month: ${overLine}
- Top spending last 30 days: ${topCats}${channelLine}`;

  const text = await runFastModel(env, "spending_summary", prompt, 160, 60 * 60 * 24 * 7);
  if (!text) return null;
  return { insight: text, insightType: "spending" };
}
