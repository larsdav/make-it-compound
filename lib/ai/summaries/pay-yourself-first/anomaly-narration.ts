/**
 * PYF anomaly narration — PYF has no categories to spike in, so the framing
 * is the large spend's share of the ONE number (available to spend), never a
 * bucket or envelope. Calm by design: nothing is "over budget" in PYF unless
 * the whole available amount is.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { AnomalySignal } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  signal: AnomalySignal,
): Promise<string> {
  const cur = (signal.currentSpendCents / 100).toFixed(0);
  const avg = (signal.averageSpendCents / 100).toFixed(0);

  const fallback =
    `Your ${signal.category} spending is ${signal.percentAbove}% above your 3-month average this month ($${cur} vs $${avg} avg) — nothing to worry about unless it wasn't planned; it just comes out of your available-to-spend.`;

  const prompt =
`The user uses a pay-yourself-first approach: savings come out first, and everything else is one "available to spend" amount — there are NO categories, envelopes, or buckets in their budget. Their spending in ${signal.category} is ${signal.percentAbove}% above their 3-month average this month ($${cur} vs $${avg} avg). In one friendly, calm sentence, describe what the data shows and note that it simply comes out of their available-to-spend amount — nothing to worry about unless it wasn't planned. Address the user directly in the second person ("you"/"your") — never the third person. Do not be alarmist. Do not mention categories, envelopes, buckets, or percentage targets. No emoji.`;

  const text = await runFastModel(env, "anomaly_narration", prompt, 60, 60 * 60 * 24 * 7);
  return text || fallback;
}

/** Large-single-purchase variant (PYF-specific): frames the purchase as a
 *  share of available-to-spend. Used wherever a caller has the purchase in
 *  hand rather than a category-spike signal. */
export async function narrateLargePurchase(
  env: CompoundEnv,
  userId: string,
  purchase: { merchant: string; amountCents: number },
): Promise<string> {
  const setup = await dbGetBudgetSetup(env.DB_CORE, userId);
  const available = setup?.payYourselfFirstData.available_to_spend_cents ?? 0;
  const usd = (purchase.amountCents / 100).toFixed(0);
  const pct = available > 0 ? Math.round((purchase.amountCents / available) * 100) : null;

  const fallback =
    `This $${usd} charge at ${purchase.merchant} is your largest single purchase this month${pct !== null ? ` — it's ${pct}% of your available-to-spend` : ""}. Nothing to worry about unless it wasn't planned.`;

  const prompt =
`The user uses a pay-yourself-first approach (savings first, the rest is one "available to spend" amount, no categories). Their largest single purchase this month is $${usd} at ${purchase.merchant}${pct !== null ? `, which is ${pct}% of their available-to-spend` : ""}. In one friendly, calm sentence, point this out and note there's nothing to worry about unless it wasn't planned. Second person ("you"/"your"). Not alarmist. No categories/envelopes/buckets. No emoji.`;

  const text = await runFastModel(env, "anomaly_narration", prompt, 60, 60 * 60 * 24 * 7);
  return text || fallback;
}
