/**
 * Plan Ahead (three-bucket) session prep — frames the client's month in
 * bucket terms: fixed bills, day-to-day spending, and sinking funds.
 * Prompt template is method-versioned; never reuse it for another method.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup, dbListSinkingFunds } from "@/lib/budget-methods/setup";
import { runSessionPrep } from "@/lib/ai/summaries/shared/session-prep-core";
import { fmtUsd } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SessionPrepArgs, SessionPrepData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  args: SessionPrepArgs,
): Promise<SessionPrepData | null> {
  const [setup, sinkingFunds] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, args.clientId),
    dbListSinkingFunds(env.DB_CORE, args.clientId),
  ]);

  let setupLines = "  - no budget setup on file";
  if (setup) {
    const md = setup.methodData;
    setupLines = [
      `  - setup ${setup.completedAt ? "complete" : "in progress"}`,
      `  - fixed bills total: ${fmtUsd(md.fixed_total_cents)}/mo`,
      `  - day-to-day spending target: ${fmtUsd(md.daytoday_budget_cents)}/mo`,
      `  - sinking-fund contributions: ${fmtUsd(md.sinking_total_cents)}/mo`,
      setup.monthlyIncomeCents !== null ? `  - take-home income: ${fmtUsd(setup.monthlyIncomeCents)}/mo` : null,
    ].filter((x): x is string => !!x).join("\n");
  }

  const fundLines = sinkingFunds.length
    ? sinkingFunds.map((f) => `  - ${f.name}: ${fmtUsd(f.savedToDateCents)} saved of ${fmtUsd(f.annualTargetCents)} target`).join("\n")
    : "  - none";

  return runSessionPrep(env, args, {
    setupBlock: `Budget setup (three-bucket plan: fixed bills / day-to-day spending / savings set aside for big expenses):
${setupLines}

Savings funds:
${fundLines}`,
    styleBlock: `Output style for this client's budgeting framework:
- The headline frames the month in BUCKET terms — day-to-day spending vs target, fixed bills, savings-fund progress (e.g. "is $240 over her day-to-day budget but ahead on her savings funds").
- Talking points reference bucket-specific patterns (day-to-day overruns, stale savings funds, fixed-bill changes).
- Suggested questions probe savings-fund decisions and day-to-day spending discipline.
- Do NOT use vocabulary from other budgeting frameworks: no per-category envelope budgets, no "give every dollar a job", no needs/wants percentage targets.`,
  });
}
