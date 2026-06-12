/**
 * Zero-based re-engagement email copy — references the categories that need
 * review, the thing a zero-based budgeter actually comes back to do.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { computeZeroBasedSpendForUsers, dbListZeroBasedCategories } from "@/lib/budget-methods/zero-based/setup";
import { extractJsonObject, fmtUsd, monthStartUtc, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { ReengagementCopy } from "@/lib/ai/summaries/shared/types";

const FALLBACK: ReengagementCopy = {
  subject:      "Your budget categories need a review",
  previewText:  "See which categories moved while you were away",
  bodyHeadline: "Your category budgets have new activity",
};

export async function generate(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  const monthStart = monthStartUtc();
  const [categories, spendMap] = await Promise.all([
    dbListZeroBasedCategories(env.DB_CORE, userId),
    computeZeroBasedSpendForUsers([userId], env, monthStart),
  ]);
  if (categories.length === 0) return FALLBACK;
  const spend = spendMap.get(userId);

  const over = categories
    .map((c) => ({ name: c.name, delta: (spend?.spentByCategory.get(c.id) ?? 0) - c.monthlyBudgetCents }))
    .filter((c) => c.delta > 0)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3);
  const unmappedCount = spend?.unmapped.length ?? 0;

  const lines = [
    over.length > 0
      ? `Categories over budget: ${over.map((c) => `${c.name} (+${fmtUsd(c.delta)})`).join(", ")}`
      : "All categories within budget so far this month",
    unmappedCount > 0 ? `${unmappedCount} transactions are waiting for a category` : null,
  ].filter((x): x is string => !!x);

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. They budget zero-based (every dollar assigned to a category) — reference the categories that need their review so it feels personal. Address the reader directly in the second person ("you"/"your") in all copy — never the third person.

User's budget snapshot:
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
