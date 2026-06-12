/**
 * 50/30/20 session prep — frames the client's month in PERCENTAGE terms:
 * each bucket's actual share of income against its target share, and whether
 * the targets still fit. Prompt template is method-versioned.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { computeFiftyThirtyTwentySpendForUsers } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { fiftyThirtyTwentyTargetCents } from "@/lib/budget-methods/types";
import { runSessionPrep } from "@/lib/ai/summaries/shared/session-prep-core";
import { fmtUsd, monthStartUtc } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SessionPrepArgs, SessionPrepData } from "@/lib/ai/summaries/shared/types";

const BUCKET_LABEL = { needs: "Needs", wants: "Wants", savings: "Savings & debt" } as const;

export async function generate(
  env: CompoundEnv,
  args: SessionPrepArgs,
): Promise<SessionPrepData | null> {
  const monthStart = monthStartUtc();
  const [setup, spendMap] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, args.clientId),
    computeFiftyThirtyTwentySpendForUsers([args.clientId], env, monthStart),
  ]);
  const spend = spendMap.get(args.clientId);

  let setupLines = "  - no budget setup on file";
  if (setup) {
    const md = setup.fiftyThirtyTwentyData;
    const income = setup.monthlyIncomeCents;
    const targets = [
      ["needs", md.needs_target_pct],
      ["wants", md.wants_target_pct],
      ["savings", md.savings_target_pct],
    ] as const;
    const rows = targets.map(([bucket, pct]) => {
      const actual = spend?.spentByBucket[bucket] ?? 0;
      const target = fiftyThirtyTwentyTargetCents(income, pct);
      const actualPct = income !== null && income > 0 ? Math.round((actual / income) * 100) : null;
      return `  - ${BUCKET_LABEL[bucket]}: ${fmtUsd(actual)} spent${actualPct !== null ? ` (${actualPct}% of income)` : ""} against a ${pct}% target${target !== null ? ` (${fmtUsd(target)})` : ""}`;
    });
    setupLines = [
      `  - setup ${setup.completedAt ? "complete" : "in progress"}`,
      income !== null ? `  - take-home income: ${fmtUsd(income)}/mo` : null,
      ...rows,
    ].filter((x): x is string => !!x).join("\n");
  }

  return runSessionPrep(env, args, {
    setupBlock: `Budget setup (50/30/20-style split — income divided across needs / wants / savings at target percentages):
${setupLines}`,
    styleBlock: `Output style for this client's budgeting framework:
- The headline frames the month in PERCENTAGE terms — a bucket's actual share of income against its target share (e.g. "Wants spending is at 38% against her 30% target").
- Talking points reference proportions and the balance across the three buckets.
- Suggested questions explore whether the target percentages still fit the client's life.
- Do NOT use vocabulary from other budgeting frameworks: no per-category envelope budgets, no "give every dollar a job", no day-to-day/fixed/sinking-fund buckets.`,
  });
}
