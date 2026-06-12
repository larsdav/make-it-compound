/**
 * 50/30/20 anomaly narration — frames an unusual spend by where it pushes
 * the affected bucket's share of income relative to its target ceiling.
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
    `${signal.category} spending is ${signal.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg) — worth a look at how your needs/wants/savings split is tracking.`;

  const prompt =
`The user budgets with a needs/wants/savings percentage split of income. Their spending in ${signal.category} is ${signal.percentAbove}% above their 3-month average this month ($${cur} vs $${avg} avg). In one friendly sentence, describe what the data shows and note that it nudges the affected bucket's share of income toward its target ceiling. Address the user directly in the second person ("you"/"your") — never the third person. Do not be alarmist. Do not mention per-category envelope budgets or day-to-day/fixed/sinking-fund buckets. No emoji.`;

  const text = await runFastModel(env, "anomaly_narration", prompt, 60, 60 * 60 * 24 * 7);
  return text || fallback;
}
