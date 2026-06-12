/**
 * Plan-ahead (three buckets) framing band for /app/budget — the method has
 * no dashboard component (the classic envelope page IS its day-to-day view),
 * so the budget page frames the envelopes with the plan the user set up:
 * fixed bills / day-to-day / sinking funds vs monthly income.
 *
 * Pure-props server component. The teal/amber/rose palette is this method's
 * own (CLAUDE.md rule — matches the onboarding summary) and never leaks to
 * other methods' surfaces.
 */

import Link from "next/link";
import { fmtCentsRound } from "@/lib/format";
import type { PlanAheadMethodData } from "@/lib/budget-methods/types";

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

export default function PlanAheadBucketBand({
  data,
  monthlyIncomeCents,
}: {
  data: PlanAheadMethodData;
  monthlyIncomeCents: number | null;
}) {
  const income = monthlyIncomeCents ?? 0;
  const planned = data.fixed_total_cents + data.daytoday_budget_cents + data.sinking_total_cents;
  if (planned <= 0) return null;
  const base = income > 0 ? income : planned;
  const fixedPct    = (data.fixed_total_cents / base) * 100;
  const daytodayPct = (data.daytoday_budget_cents / base) * 100;
  const sinkingPct  = (data.sinking_total_cents / base) * 100;
  const remainderCents = income > 0 ? income - planned : null;

  const rows = [
    { label: "Fixed bills",         cents: data.fixed_total_cents,     dot: "bg-teal-500" },
    { label: "Day-to-day spending", cents: data.daytoday_budget_cents, dot: "bg-amber-400" },
    { label: "Sinking funds",       cents: data.sinking_total_cents,   dot: "bg-rose-400" },
  ];

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Your three buckets</h2>
        <Link
          href="/app/onboarding/plan-ahead"
          className="text-xs font-semibold text-brand-green dark:text-emerald-400 hover:underline min-h-[32px] inline-flex items-center"
        >
          Adjust plan
        </Link>
      </div>

      <div className="h-3 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden flex mb-4" role="img"
           aria-label={`Plan: ${fmtCentsRound(data.fixed_total_cents)} fixed, ${fmtCentsRound(data.daytoday_budget_cents)} day-to-day, ${fmtCentsRound(data.sinking_total_cents)} sinking funds`}>
        <div className="bg-teal-500"  style={{ width: `${clampPct(fixedPct)}%` }} />
        <div className="bg-amber-400" style={{ width: `${clampPct(daytodayPct)}%` }} />
        <div className="bg-rose-400"  style={{ width: `${clampPct(sinkingPct)}%` }} />
      </div>

      <ul className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-2 text-sm">
            <span aria-hidden className={`h-2.5 w-2.5 rounded-full shrink-0 ${r.dot}`} />
            <span className="text-gray-500 dark:text-ink-50/65 flex-1 min-w-0 truncate">{r.label}</span>
            <strong className="text-brand-black dark:text-ink-50 tabular-nums">{fmtCentsRound(r.cents)}</strong>
          </li>
        ))}
      </ul>

      {remainderCents !== null && (
        <p className="mt-3 text-xs text-gray-500 dark:text-ink-50/65">
          {remainderCents >= 0
            ? <>Planned {fmtCentsRound(planned)} of {fmtCentsRound(income)} expected income — {fmtCentsRound(remainderCents)} unassigned.</>
            : <>Planned {fmtCentsRound(planned)} against {fmtCentsRound(income)} expected income — {fmtCentsRound(Math.abs(remainderCents))} over.</>}
        </p>
      )}
    </section>
  );
}
