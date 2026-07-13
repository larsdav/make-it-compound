/**
 * Month-pace meter — the hero's "how is the month going?" cell body.
 *
 * A single-fill meter: the track is the whole month's plan, the fill is what's
 * been spent, and a tick marks where "today" sits in the month — so on-pace vs.
 * over-pace is visible at a glance without reading a number. All figures are
 * also in text (the meter is aria-hidden decoration), colors follow the app's
 * status semantics (emerald = at/under pace, rose = over), and the copy is
 * informational only — arithmetic, never advice.
 *
 * Server-safe (no state); rendered by the dashboard stat strip. Pure math in
 * [[lib/budget/month-pace]] (tested there).
 */

import type { MonthPace } from "@/lib/budget/month-pace";
import { fmtCents as fmt } from "@/lib/format";

export function MonthPaceMeter({ pace }: { pace: MonthPace }) {
  const overPace = (pace.paceDeltaCents ?? 0) > 0;
  // Fill is capped at 100%; a blown plan reads from the rose fill + the text.
  const fillPct = Math.min(100, Math.max(0, pace.planUsedPct ?? 0));

  return (
    <>
      {/* Meter: plan track, spend fill, today tick. Decorative — every figure
          is in the surrounding text. */}
      <div className="relative h-2 rounded-full bg-stone-200 dark:bg-ink-700 mt-2 mb-1.5" aria-hidden="true">
        <div
          className={`absolute inset-y-0 left-0 rounded-full ${overPace ? "bg-rose-500 dark:bg-rose-400" : "bg-brand-green dark:bg-emerald-400"}`}
          style={{ width: `${fillPct}%` }}
        />
        <div
          className="absolute -inset-y-0.5 w-0.5 rounded bg-gray-500/70 dark:bg-ink-50/50"
          style={{ left: `${pace.monthElapsedPct}%` }}
          title={`Day ${pace.daysElapsed} of ${pace.daysInMonth}`}
        />
      </div>

      <p className="text-xs text-gray-500 dark:text-ink-50/65 tabular-nums">
        of {fmt(pace.planCents)} {pace.planNoun} ·{" "}
        {pace.paceDeltaCents === 0 ? (
          <span className="font-semibold text-brand-green dark:text-emerald-400">on pace</span>
        ) : (
          <span className={`font-semibold ${overPace ? "text-rose-600 dark:text-rose-400" : "text-brand-green dark:text-emerald-400"}`}>
            {fmt(Math.abs(pace.paceDeltaCents ?? 0))} {overPace ? "over" : "under"} pace for day {pace.daysElapsed}
          </span>
        )}
      </p>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 tabular-nums">
        {(pace.remainingCents ?? 0) > 0
          ? <>{fmt(pace.remainingCents!)} left · ≈ {fmt(pace.perDayToStayOnPlanCents ?? 0)}/day stays on plan</>
          : <>Plan for the month is fully spent · {pace.daysLeft} day{pace.daysLeft === 1 ? "" : "s"} left</>}
      </p>
    </>
  );
}
