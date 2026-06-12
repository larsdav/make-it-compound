/**
 * Zero-based session prep — frames the client's month in CATEGORY terms:
 * which envelope categories are over budget, by how many dollars, and where
 * dollars could be reassigned. Prompt template is method-versioned.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { computeZeroBasedSpendForUsers, dbListZeroBasedCategories } from "@/lib/budget-methods/zero-based/setup";
import { runSessionPrep } from "@/lib/ai/summaries/shared/session-prep-core";
import { fmtUsd, monthStartUtc } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SessionPrepArgs, SessionPrepData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  args: SessionPrepArgs,
): Promise<SessionPrepData | null> {
  const monthStart = monthStartUtc();
  const [setup, categories, spendMap] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, args.clientId),
    dbListZeroBasedCategories(env.DB_CORE, args.clientId),
    computeZeroBasedSpendForUsers([args.clientId], env, monthStart),
  ]);
  const spend = spendMap.get(args.clientId);

  let setupLines = "  - no budget setup on file";
  if (setup) {
    const rows = categories.map((c) => {
      const spent = spend?.spentByCategory.get(c.id) ?? 0;
      const delta = spent - c.monthlyBudgetCents;
      const status = delta > 0 ? `OVER by ${fmtUsd(delta)}` : `${fmtUsd(-delta)} left`;
      return `  - ${c.categoryGroup} > ${c.name}: ${fmtUsd(spent)} of ${fmtUsd(c.monthlyBudgetCents)} (${status})`;
    });
    setupLines = [
      `  - setup ${setup.completedAt ? "complete" : "in progress"}`,
      setup.monthlyIncomeCents !== null ? `  - take-home income, fully assigned: ${fmtUsd(setup.monthlyIncomeCents)}/mo` : null,
      ...rows,
    ].filter((x): x is string => !!x).join("\n");
  }

  return runSessionPrep(env, args, {
    setupBlock: `Budget setup (zero-based plan — every dollar of income assigned to a category):
${setupLines}`,
    styleBlock: `Output style for this client's budgeting framework:
- The headline frames the month in CATEGORY terms — how many categories are over budget and which one leads, with the dollar delta (e.g. "has 4 categories over budget, led by Dining out (+$180)").
- Talking points list specific categories with dollar deltas.
- Suggested questions focus on where to reassign dollars and which categories need restructuring.
- Do NOT use vocabulary from other budgeting frameworks: no day-to-day/fixed/savings buckets, no needs/wants percentage targets.`,
  });
}
