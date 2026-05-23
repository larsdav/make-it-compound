"use client";

/**
 * Circular health-score dial for the dashboard. Pulled out as its own
 * client component because the conic-gradient fill animates on mount and
 * the expand/collapse for the component breakdown is local state.
 *
 * No chart library — pure CSS conic-gradient. Color band thresholds match
 * narrativeBand() in lib/health-score.ts.
 */

import { useEffect, useState } from "react";

interface Components {
  spendingVsBudget:    number;
  savingsRate:         number;
  categoryConsistency: number;
  engagement:          number;
}

interface Payload {
  score:         number | null;
  previousScore: number | null;
  delta:         number | null;
  narrative:     string | null;
  components:    Components | null;
  scoreDate:     string | null;
}

function colorForScore(score: number): string {
  if (score >= 80) return "#10b981";  // emerald-500
  if (score >= 60) return "#eab308";  // yellow-500
  if (score >= 40) return "#f97316";  // orange-500
  return "#e11d48";                    // rose-600
}

export function BudgetHealthScore() {
  const [data, setData]       = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Let the browser honor the server's Cache-Control header
        // (private, max-age=600, stale-while-revalidate=21600). Score
        // updates weekly so re-fetching on every mount was wasteful.
        const res = await fetch("/api/health-score/latest");
        if (!res.ok) return;
        const json = (await res.json()) as Payload;
        if (!cancelled) setData(json);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5 sm:p-6 h-full min-h-[200px] animate-pulse flex items-center gap-4 sm:gap-5">
        <div className="h-24 w-24 sm:h-28 sm:w-28 rounded-full bg-stone-200 dark:bg-gray-700 shrink-0" />
        <div className="flex-1 min-w-0 space-y-2">
          <div className="h-3 w-24 bg-stone-200 dark:bg-gray-700 rounded" />
          <div className="h-3 w-full bg-stone-200 dark:bg-gray-700 rounded" />
          <div className="h-3 w-4/5 bg-stone-200 dark:bg-gray-700 rounded" />
        </div>
      </div>
    );
  }

  // First-time user — gentle empty state, not a "0".
  if (!data || data.score === null) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5 sm:p-6 h-full min-h-[200px] flex flex-col items-center justify-center text-center">
        <h2 className="text-sm font-bold text-brand-black dark:text-white uppercase tracking-wider mb-1">Budget health score</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Your first score lands next Monday morning.
        </p>
      </div>
    );
  }

  const { score, delta, narrative, components } = data;
  const color = colorForScore(score);
  const arcPct = (score / 100) * 360;

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-5 sm:p-6 h-full flex flex-col">
      <div className="flex items-start gap-4 sm:gap-5 flex-1 min-h-0">
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          aria-label={`Health score ${score} of 100 — tap for breakdown`}
          className="relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-brand-green focus:ring-offset-2 dark:focus:ring-offset-gray-900"
        >
          <div
            className="h-24 w-24 sm:h-28 sm:w-28 rounded-full grid place-items-center transition-all duration-500"
            style={{
              background: `conic-gradient(${color} ${arcPct}deg, #e7e5e4 ${arcPct}deg)`,
            }}
            role="progressbar"
            aria-label="Budget health score"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={score}
            aria-valuetext={`${score} out of 100`}
          >
            <div className="h-[72px] w-[72px] sm:h-20 sm:w-20 rounded-full bg-white dark:bg-gray-900 grid place-items-center">
              <div>
                <p className="text-2xl sm:text-3xl font-bold text-brand-black dark:text-white leading-none">{score}</p>
                <p className="text-[10px] text-slate-400 text-center uppercase tracking-wider mt-0.5">/ 100</p>
              </div>
            </div>
          </div>
        </button>

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-1.5">
            <h2 className="text-xs sm:text-sm font-bold text-brand-black dark:text-white uppercase tracking-wider">Health score</h2>
            {delta !== null && delta !== 0 && (
              <span className={`text-[11px] sm:text-xs font-semibold ${delta > 0 ? "text-emerald-600" : "text-rose-600"}`}>
                {delta > 0 ? "↑" : "↓"} {Math.abs(delta)} vs last week
              </span>
            )}
          </div>
          {narrative && (
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-4">{narrative}</p>
          )}
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-2">Tap the dial for the breakdown</p>
        </div>
      </div>

      {expanded && components && (
        <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 pt-5 border-t border-stone-100 dark:border-gray-800">
          {[
            { label: "Spending vs. budget",   value: components.spendingVsBudget },
            { label: "Savings rate",          value: components.savingsRate },
            { label: "Category consistency",  value: components.categoryConsistency },
            { label: "Engagement",            value: components.engagement },
          ].map((row) => (
            <div key={row.label} className="flex items-center justify-between">
              <dt className="text-xs text-slate-500 dark:text-slate-400">{row.label}</dt>
              <dd className="text-sm font-semibold text-brand-black dark:text-white">{row.value} / 25</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
