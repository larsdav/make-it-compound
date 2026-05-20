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
        const res = await fetch("/api/health-score/latest", { cache: "no-store" });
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
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 animate-pulse">
        <div className="h-32 w-32 rounded-full bg-stone-200 dark:bg-gray-700 mx-auto" />
      </div>
    );
  }

  // First-time user — gentle empty state, not a "0".
  if (!data || data.score === null) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 text-center">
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
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
      <div className="flex items-center gap-6">
        <button
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          aria-label="Toggle score breakdown"
          className="relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-brand-green"
        >
          <div
            className="h-28 w-28 rounded-full grid place-items-center transition-all duration-500"
            style={{
              background: `conic-gradient(${color} ${arcPct}deg, #e7e5e4 ${arcPct}deg)`,
            }}
            role="progressbar"
            aria-label="Budget health score"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={score}
          >
            <div className="h-20 w-20 rounded-full bg-white dark:bg-gray-900 grid place-items-center">
              <div>
                <p className="text-3xl font-bold text-brand-black dark:text-white leading-none">{score}</p>
                <p className="text-[10px] text-slate-400 text-center uppercase tracking-wider">/ 100</p>
              </div>
            </div>
          </div>
        </button>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <h2 className="text-sm font-bold text-brand-black dark:text-white uppercase tracking-wider">Health score</h2>
            {delta !== null && delta !== 0 && (
              <span className={`text-xs font-semibold ${delta > 0 ? "text-emerald-600" : "text-rose-600"}`}>
                {delta > 0 ? "↑" : "↓"} {Math.abs(delta)} from last week
              </span>
            )}
          </div>
          {narrative && (
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{narrative}</p>
          )}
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
