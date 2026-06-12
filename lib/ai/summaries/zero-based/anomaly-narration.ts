/**
 * Zero-based anomaly narration — frames an unusual spend against the
 * envelope category it lands in, pointing at the reassign move.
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
    `${signal.category} spending is ${signal.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg) — worth checking that category's remaining budget.`;

  const prompt =
`The user budgets zero-based: every dollar of income is assigned to a category, and overspending in one category means reassigning dollars from another. Their spending in ${signal.category} is ${signal.percentAbove}% above their 3-month average this month ($${cur} vs $${avg} avg). In one friendly sentence, describe what the data shows and gently note this may call for reassigning dollars from another category. Address the user directly in the second person ("you"/"your") — never the third person. Do not be alarmist. Do not mention day-to-day/fixed/savings buckets or needs/wants percentages. No emoji.`;

  const text = await runFastModel(env, "anomaly_narration", prompt, 60, 60 * 60 * 24 * 7);
  return text || fallback;
}
