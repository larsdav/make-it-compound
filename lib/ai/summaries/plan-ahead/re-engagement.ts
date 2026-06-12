/**
 * Plan Ahead (three-bucket) re-engagement email copy — references the
 * client's savings-fund progress and day-to-day bucket status, the things a
 * three-bucket budgeter actually cares about coming back to.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup, dbListFixedBills, dbListSinkingFunds, computeMonthActualsForUsers } from "@/lib/budget-methods/setup";
import { extractJsonObject, fmtUsd, monthStartUtc, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { ReengagementCopy } from "@/lib/ai/summaries/shared/types";

const FALLBACK: ReengagementCopy = {
  subject:      "Your budget update is waiting",
  previewText:  "See where your three buckets stand",
  bodyHeadline: "Your spending and savings funds have moved",
};

export async function generate(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  const monthStart = monthStartUtc();
  const [setup, sinkingFunds, fixedBills] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, userId),
    dbListSinkingFunds(env.DB_CORE, userId),
    dbListFixedBills(env.DB_CORE, userId),
  ]);
  if (!setup) return FALLBACK;
  const actuals = await computeMonthActualsForUsers(
    [userId],
    new Map([[userId, fixedBills.map((b) => b.merchantName)]]),
    env,
    monthStart,
  );
  const act = actuals.get(userId);

  const md = setup.methodData;
  const lines = [
    `Day-to-day spending this month: ${fmtUsd(act?.daytodayActualCents ?? 0)} of a ${fmtUsd(md.daytoday_budget_cents)} target`,
    ...sinkingFunds.slice(0, 3).map((f) =>
      `Savings fund "${f.name}": ${fmtUsd(f.savedToDateCents)} of ${fmtUsd(f.annualTargetCents)} target`,
    ),
  ];

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. They budget with a three-bucket plan (fixed bills / day-to-day spending / savings funds for big expenses) — reference their bucket status or savings-fund progress so it feels personal. Address the reader directly in the second person ("you"/"your") in all copy — never the third person.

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
