/**
 * 50/30/20 re-engagement email copy — references the balance across the
 * three buckets, the read a percentage-split budgeter comes back for.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { computeFiftyThirtyTwentySpendForUsers } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { extractJsonObject, monthStartUtc, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { ReengagementCopy } from "@/lib/ai/summaries/shared/types";

const FALLBACK: ReengagementCopy = {
  subject:      "How balanced is your spending this month?",
  previewText:  "See where your needs, wants, and savings stand",
  bodyHeadline: "Your three buckets have moved since your last visit",
};

export async function generate(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  const monthStart = monthStartUtc();
  const [setup, spendMap] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, userId),
    computeFiftyThirtyTwentySpendForUsers([userId], env, monthStart),
  ]);
  if (!setup) return FALLBACK;
  const spend = spendMap.get(userId);
  const income = setup.monthlyIncomeCents;
  const md = setup.fiftyThirtyTwentyData;

  const pctOf = (cents: number) =>
    income !== null && income > 0 ? `${Math.round((cents / income) * 100)}%` : `$${Math.round(cents / 100)}`;
  const lines = [
    `Needs: ${pctOf(spend?.spentByBucket.needs ?? 0)} of income vs a ${md.needs_target_pct}% target`,
    `Wants: ${pctOf(spend?.spentByBucket.wants ?? 0)} of income vs a ${md.wants_target_pct}% target`,
    `Savings & debt: ${pctOf(spend?.spentByBucket.savings ?? 0)} of income vs a ${md.savings_target_pct}% target`,
  ];

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. They budget with a needs/wants/savings percentage split — reference the balance across the three buckets so it feels personal. Address the reader directly in the second person ("you"/"your") in all copy — never the third person.

User's budget snapshot (month to date):
${lines.join("\n")}

Return JSON ONLY (no prose):
{"subject": "max 9 words, no emoji, specific", "previewText": "max 12 words", "bodyHeadline": "max 12 words"}`;

  const text = await runFastModel(env, "reengage", prompt, 120, 60 * 60 * 24 * 7);
  const parsed = extractJsonObject(text) as Partial<ReengagementCopy> | null;
  if (!parsed) return FALLBACK;
  return {
    subject:      parsed.subject?.trim()      || FALLBACK.subject,
    previewText:  parsed.previewText?.trim()  || FALLBACK.previewText,
    bodyHeadline: parsed.bodyHeadline?.trim() || FALLBACK.bodyHeadline,
  };
}
