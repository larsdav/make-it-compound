/**
 * Custom-method anomaly narration — frames an unusual spend by where it
 * pushes the client's coach-defined buckets. The signal's category is a
 * regular transaction category (not a custom bucket), so the copy nods to
 * the user's coach-built plan without inventing bucket names.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { AnomalySignal } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  signal: AnomalySignal,
): Promise<string> {
  const cur = (signal.currentSpendCents / 100).toFixed(0);
  const avg = (signal.averageSpendCents / 100).toFixed(0);

  const fallback =
    `${signal.category} spending is ${signal.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg) — worth checking which of your plan's buckets it lands in.`;

  const prompt =
`The user budgets with a custom set of buckets their financial coach designed (you don't know the bucket names — do NOT invent any). Their spending in ${signal.category} is ${signal.percentAbove}% above their 3-month average this month ($${cur} vs $${avg} avg). In one friendly sentence, describe what the data shows and note it's worth seeing which bucket of their plan this lands in. Address the user directly in the second person ("you"/"your") — never the third person. Do not be alarmist. Do not mention needs/wants/savings splits, envelope budgets, or day-to-day/fixed/sinking-fund buckets. No emoji.`;

  const text = await runFastModel(env, "anomaly_narration", prompt, 60, 60 * 60 * 24 * 7);
  return text || fallback;
}
