/**
 * Custom-method session prep — frames the client's month in the COACH'S OWN
 * vocabulary: each snapshot bucket's actual vs the client's effective target,
 * referenced by the bucket's actual name ("Sarah is $40 over in her Joy fund"),
 * never generic terms. Buckets without a description or examples are
 * referenced by name only — the model is told not to assume what they mean.
 * Prompt template is method-versioned.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { buildCustomMonthSummary } from "@/lib/budget-methods/custom/summary";
import { runSessionPrep } from "@/lib/ai/summaries/shared/session-prep-core";
import { fmtUsd, monthStartUtc } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SessionPrepArgs, SessionPrepData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  args: SessionPrepArgs,
): Promise<SessionPrepData | null> {
  const summary = await buildCustomMonthSummary(env, args.clientId, monthStartUtc());

  let setupLines = "  - no budget setup on file";
  let frameworkName = "a custom framework their coach designed";
  if (summary) {
    frameworkName = `"${summary.clientSetup.snapshot.name}" (a framework their coach designed)`;
    const rows = summary.buckets
      .filter((b) => !b.bucket.archived)
      .map((b) => {
        const meaning = b.bucket.description
          ? ` — covers: ${b.bucket.description}`
          : b.bucket.example_transactions.length > 0
            ? ` — examples: ${b.bucket.example_transactions.slice(0, 3).join(", ")}`
            : " — (no description on file; do not assume what this bucket represents)";
        const target = b.targetCents !== null ? ` against a ${fmtUsd(b.targetCents)} target` : " (no target set)";
        return `  - ${b.bucket.name}: ${fmtUsd(b.actualCents)} spent${target}${meaning}`;
      });
    setupLines = [
      `  - setup ${summary.setup.completedAt ? "complete" : "in progress"}`,
      summary.setup.monthlyIncomeCents !== null
        ? `  - take-home income: ${fmtUsd(summary.setup.monthlyIncomeCents)}/mo`
        : null,
      ...rows,
    ].filter((x): x is string => !!x).join("\n");
  }

  return runSessionPrep(env, args, {
    setupBlock: `Budget setup (the client budgets with ${frameworkName} — coach-defined buckets with per-bucket dollar targets):
${setupLines}`,
    styleBlock: `Output style for this client's budgeting framework:
- ALWAYS reference buckets by their exact coach-given names as listed above — never call them "Bucket 1", "category", or a generic term.
- The headline names the most notable bucket and its dollar position vs target (e.g. "Marcus has spent 110% of his Tithe target but is well under on Lifestyle").
- Talking points compare each notable bucket's spend to its target in dollars and percentages.
- For a bucket marked "(no description on file…)", reference it by name only and make NO assumption about what it represents.
- Do NOT use vocabulary from other budgeting frameworks: no needs/wants/savings split, no "give every dollar a job", no day-to-day/fixed/sinking-fund buckets.`,
  });
}
