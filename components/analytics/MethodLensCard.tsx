/**
 * Method lens on /app/analytics — a current-month, method-shaped view of
 * spending rendered above the generic category charts. Pure-props server
 * component; data comes from computeMethodLens (lib/budget-methods/
 * analytics-lens.ts). Renders nothing for zero-based/custom (their method
 * dashboards already itemize per bucket) and for users without a completed
 * setup.
 *
 * Bar colors: emerald under target, amber at 80–100%, rose over — the
 * generic pace palette, NOT the plan-ahead bucket palette (that one stays
 * inside plan-ahead surfaces; here plan-ahead rows use the same pace bars).
 */

import { fmtCentsRound } from "@/lib/format";
import type { MethodLens } from "@/lib/budget-methods/analytics-lens";

function paceColor(actual: number, target: number | null): string {
  if (target === null || target <= 0) return "bg-stone-300 dark:bg-ink-700";
  const ratio = actual / target;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

function LensBar({ label, actualCents, targetCents, targetLabel }: {
  label: string;
  actualCents: number;
  targetCents: number | null;
  targetLabel: string;
}) {
  const pct = targetCents && targetCents > 0
    ? Math.min(100, Math.round((actualCents / targetCents) * 100))
    : 0;
  return (
    <li>
      <div className="flex items-center justify-between text-sm mb-1">
        <span className="text-brand-black dark:text-ink-50">{label}</span>
        <span className="text-xs text-gray-500 dark:text-ink-50/65">
          <strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(actualCents)}</strong>
          {" "}of {targetLabel}
        </span>
      </div>
      <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden">
        <div className={`h-full ${paceColor(actualCents, targetCents)}`} style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
    </li>
  );
}

const BUCKET_LABELS = { needs: "Needs", wants: "Wants", savings: "Savings" } as const;

export default function MethodLensCard({ lens }: { lens: MethodLens | null }) {
  if (!lens) return null;

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
        This month through your {lens.methodName} lens
      </h2>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4">
        Current-month spending in your budget method&apos;s own terms.
      </p>

      {lens.buckets && (
        <>
          <ul className="space-y-3">
            {lens.buckets.map((b) => (
              <LensBar
                key={b.bucket}
                label={`${BUCKET_LABELS[b.bucket]} (${b.targetPct}%)`}
                actualCents={b.actualCents}
                targetCents={b.targetCents}
                targetLabel={
                  b.targetCents !== null
                    ? `${fmtCentsRound(b.targetCents)} target${b.actualPct !== null ? ` · ${b.actualPct}% of income` : ""}`
                    : `${b.targetPct}% target`
                }
              />
            ))}
          </ul>
          {(lens.unmappedCents ?? 0) > 0 && (
            <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
              {fmtCentsRound(lens.unmappedCents!)} of this month&apos;s spending isn&apos;t sorted
              into a bucket yet — it&apos;ll appear here once it&apos;s categorized.
            </p>
          )}
        </>
      )}

      {lens.planAhead && (
        <>
          <ul className="space-y-3">
            <LensBar
              label="Fixed bills"
              actualCents={lens.planAhead.fixedActualCents}
              targetCents={lens.planAhead.fixedBudgetCents}
              targetLabel={`${fmtCentsRound(lens.planAhead.fixedBudgetCents)} planned`}
            />
            <LensBar
              label="Day-to-day spending"
              actualCents={lens.planAhead.daytodayActualCents}
              targetCents={lens.planAhead.daytodayBudgetCents}
              targetLabel={`${fmtCentsRound(lens.planAhead.daytodayBudgetCents)} planned`}
            />
          </ul>
          <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
            Plus {fmtCentsRound(lens.planAhead.sinkingBudgetCents)}/month set aside for sinking funds.
          </p>
        </>
      )}

      {lens.payYourselfFirst && (
        <>
          <ul className="space-y-3">
            <LensBar
              label="Spending"
              actualCents={lens.payYourselfFirst.spentCents}
              targetCents={lens.payYourselfFirst.availableToSpendCents}
              targetLabel={`${fmtCentsRound(lens.payYourselfFirst.availableToSpendCents)} available`}
            />
          </ul>
          <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
            Savings come out first — {fmtCentsRound(lens.payYourselfFirst.savingsTargetCents)}/month —
            and the rest is yours to spend without category tracking.
          </p>
        </>
      )}
    </section>
  );
}
