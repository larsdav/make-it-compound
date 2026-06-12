/**
 * Plan Ahead (three-bucket) spending summary — the weekly dashboard insight,
 * framed against the client's day-to-day target and savings-fund plan.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup, dbListFixedBills, computeMonthActualsForUsers } from "@/lib/budget-methods/setup";
import type { InsightInput } from "@/lib/ai/insights";
import { fmtUsd, monthStartUtc, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SpendingSummaryData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  userId: string,
  input: InsightInput,
): Promise<SpendingSummaryData | null> {
  const monthStart = monthStartUtc();
  const [setup, fixedBills] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, userId),
    dbListFixedBills(env.DB_CORE, userId),
  ]);
  if (!setup) return null;
  const actuals = await computeMonthActualsForUsers(
    [userId],
    new Map([[userId, fixedBills.map((b) => b.merchantName)]]),
    env,
    monthStart,
  );
  const act = actuals.get(userId);

  const md = setup.methodData;
  const topCats = (input.topCategories ?? []).slice(0, 5)
    .map((c) => `${c.category}: $${Math.round(c.dollars)}`)
    .join(", ") || "no transaction data yet";

  const prompt = `You are a friendly financial data observer speaking directly to the user, who budgets with a three-bucket plan (fixed bills / day-to-day spending / savings set aside for big expenses). Write TWO observation sentences (no markdown, no bullets, no preamble): the first notes where this month's day-to-day spending stands against the target with a number, the second notes a related pattern in the top categories or savings setup. Address the user in the second person ("you"/"your") — never the third person. Be specific with numbers. Never give financial advice or tell the user what to do — only observe what the data shows. Do not mention per-category envelope budgets or needs/wants percentages — those belong to other budgeting frameworks.

User context:
- Day-to-day spending so far this month: ${fmtUsd(act?.daytodayActualCents ?? 0)} of a ${fmtUsd(md.daytoday_budget_cents)} target
- Fixed bills planned: ${fmtUsd(md.fixed_total_cents)}/mo · savings set aside: ${fmtUsd(md.sinking_total_cents)}/mo
- Top spending last 30 days: ${topCats}`;

  const text = await runFastModel(env, "spending_summary", prompt, 160, 60 * 60 * 24 * 7);
  if (!text) return null;
  return { insight: text, insightType: "spending" };
}
