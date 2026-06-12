/**
 * Plan Ahead (three-bucket) anomaly narration — frames an unusual spend as a
 * candidate for "setting money aside" (the method's sinking-fund move),
 * without naming the trademarked methodology.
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
    `${signal.category} spending is ${signal.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg) — the kind of expense a savings fund can absorb next time.`;

  const prompt =
`The user budgets with a three-bucket plan: fixed bills, day-to-day spending, and savings funds set aside for big irregular expenses. Their spending in ${signal.category} is ${signal.percentAbove}% above their 3-month average this month ($${cur} vs $${avg} avg). In one friendly sentence, describe what the data shows and gently note that a savings fund set aside in advance can keep an expense like this from being a surprise. Address the user directly in the second person ("you"/"your") — never the third person. Do not be alarmist. Do not mention per-category envelope budgets or needs/wants percentages. No emoji.`;

  const text = await runFastModel(env, "anomaly_narration", prompt, 60, 60 * 60 * 24 * 7);
  return text || fallback;
}
