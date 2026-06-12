/**
 * Custom-method re-engagement email copy — references the coach's own
 * framework name and bucket positions, the read a coach-guided budgeter
 * comes back for. Unexplained buckets are named, never interpreted.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { buildCustomMonthSummary } from "@/lib/budget-methods/custom/summary";
import { extractJsonObject, monthStartUtc, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { ReengagementCopy } from "@/lib/ai/summaries/shared/types";

const FALLBACK: ReengagementCopy = {
  subject:      "How is your plan tracking this month?",
  previewText:  "See where each of your buckets stands",
  bodyHeadline: "Your coach's plan has moved since your last visit",
};

export async function generate(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  const summary = await buildCustomMonthSummary(env, userId, monthStartUtc());
  if (!summary) return FALLBACK;

  const lines = summary.buckets
    .filter((b) => !b.bucket.archived)
    .slice(0, 6)
    .map((b) => {
      const target = b.targetCents !== null ? ` of a $${Math.round(b.targetCents / 100)} target` : " (no target)";
      return `${b.bucket.name}: $${Math.round(b.actualCents / 100)}${target}`;
    });

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. They budget with "${summary.clientSetup.snapshot.name}" — buckets their financial coach designed. Reference a bucket by its EXACT name from the snapshot below so it feels personal; never rename a bucket or guess what it covers. Address the reader directly in the second person ("you"/"your") in all copy — never the third person.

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
