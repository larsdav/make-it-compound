"use client";

/**
 * Past-monthly-reports list with an inline expand-to-full-detail.
 *
 * Each card is the "at-a-glance" view (headline + 3 totals + health
 * score). Tapping a card loads the full report JSON from
 * /api/reports/monthly/[month] and renders categories, goals, and the
 * AI narratives inline — no separate route.
 */

import { useState } from "react";

interface ListItem {
  month:       string;
  label:       string;
  headline:    string;
  totalIncome: number;
  totalSpent:  number;
  totalSaved:  number;
  healthScore: number | null;
}

interface FullReport {
  month:        string;
  label:        string;
  headline:     string;
  totalIncomeCents: number;
  totalSpentCents:  number;
  totalSavedCents:  number;
  topCategories: Array<{ name: string; spentCents: number; budgetedCents: number; deltaCents: number }>;
  biggestWin:    { title: string; narrative: string } | null;
  goalProgress:  Array<{ title: string; currentCents: number; targetCents: number; percent: number }>;
  healthScore:   number | null;
  prevHealthScore: number | null;
  coachInsight:  string | null;
  nextMonthPreview: string;
}

function fmt(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString()}`;
}

function asciiBar(percent: number): string {
  const filled = Math.round((Math.max(0, Math.min(percent, 100)) / 100) * 10);
  return "█".repeat(filled) + "░".repeat(10 - filled);
}

export default function ReportsList({ items }: { items: ListItem[] }) {
  if (items.length === 0) {
    return (
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-10 text-center">
        <div className="text-4xl mb-3" aria-hidden="true">📅</div>
        <h2 className="text-lg font-bold text-brand-black dark:text-white mb-2">No Reports Yet</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Your first monthly report lands the 1st of next month.
        </p>
      </div>
    );
  }

  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <ReportCard key={item.month} item={item} />
      ))}
    </ul>
  );
}

function ReportCard({ item }: { item: ListItem }) {
  const [expanded, setExpanded] = useState(false);
  const [full, setFull]         = useState<FullReport | null>(null);
  const [loading, setLoading]   = useState(false);

  async function toggle() {
    if (expanded) { setExpanded(false); return; }
    setExpanded(true);
    if (full) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/reports/monthly/${item.month}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json() as FullReport;
      setFull(json);
    } finally {
      setLoading(false);
    }
  }

  const scoreColor = item.healthScore !== null
    ? item.healthScore >= 80 ? "text-emerald-600"
      : item.healthScore >= 60 ? "text-yellow-600"
      : item.healthScore >= 40 ? "text-orange-600"
      : "text-rose-600"
    : "text-slate-400";

  return (
    <li className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
      <button
        onClick={toggle}
        aria-expanded={expanded}
        className="w-full text-left p-5 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-brand-green uppercase tracking-wider mb-1">{item.label}</p>
            <p className="text-sm text-brand-black dark:text-white font-medium mb-2 leading-snug">{item.headline}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <span className="text-slate-500 dark:text-slate-400">Income <strong className="text-brand-black dark:text-white">{fmt(item.totalIncome)}</strong></span>
              <span className="text-slate-500 dark:text-slate-400">Spent <strong className="text-rose-600">{fmt(item.totalSpent)}</strong></span>
              <span className="text-slate-500 dark:text-slate-400">Saved <strong className="text-brand-green">{fmt(item.totalSaved)}</strong></span>
            </div>
          </div>
          <div className="shrink-0 text-right">
            {item.healthScore !== null && (
              <>
                <p className={`text-2xl font-bold ${scoreColor}`}>{item.healthScore}</p>
                <p className="text-[10px] text-slate-400 uppercase tracking-wider">/ 100</p>
              </>
            )}
          </div>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-stone-100 dark:border-gray-800 px-5 py-5">
          {loading && <p className="text-sm text-slate-400">Loading…</p>}
          {!loading && full && <FullReportBody report={full} />}
          {!loading && !full && <p className="text-sm text-slate-400">Could not load this report.</p>}
        </div>
      )}
    </li>
  );
}

function FullReportBody({ report }: { report: FullReport }) {
  return (
    <div className="space-y-5">
      {report.topCategories.length > 0 && (
        <section>
          <h3 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-2">Top categories</h3>
          <ul className="divide-y divide-stone-100 dark:divide-gray-800">
            {report.topCategories.map((c) => {
              const delta = c.deltaCents > 0
                ? `${fmt(c.deltaCents)} over budget`
                : `${fmt(-c.deltaCents)} under budget`;
              return (
                <li key={c.name} className="flex items-baseline justify-between py-2">
                  <span className="text-sm text-brand-black dark:text-white">{c.name}</span>
                  <span className="text-sm text-right">
                    <strong className="text-brand-black dark:text-white">{fmt(c.spentCents)}</strong>
                    <span className="block text-xs text-slate-400">{delta}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {report.biggestWin && (
        <section className="rounded-xl bg-brand-green text-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wider opacity-85 mb-1">🎉 Win of the month</p>
          <p className="text-sm font-bold mb-1">{report.biggestWin.title}</p>
          <p className="text-sm opacity-95">{report.biggestWin.narrative}</p>
        </section>
      )}

      {report.goalProgress.length > 0 && (
        <section>
          <h3 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-2">Goal progress</h3>
          <ul className="space-y-3">
            {report.goalProgress.map((g) => (
              <li key={g.title}>
                <div className="flex justify-between items-baseline mb-1">
                  <span className="text-sm font-medium text-brand-black dark:text-white">{g.title}</span>
                  <span className="text-sm font-bold text-brand-green">{g.percent}%</span>
                </div>
                <p className="font-mono text-brand-green text-sm tracking-widest leading-none">{asciiBar(g.percent)}</p>
                <p className="text-xs text-slate-400 mt-0.5">{fmt(g.currentCents)} of {fmt(g.targetCents)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.coachInsight && (
        <section className="rounded-xl border-l-4 border-brand-gold bg-stone-50 dark:bg-gray-800 px-4 py-3">
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Coach insight</p>
          <p className="text-sm text-brand-black dark:text-white">{report.coachInsight}</p>
        </section>
      )}

      <section>
        <h3 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Next month</h3>
        <p className="text-sm text-brand-black dark:text-white">{report.nextMonthPreview}</p>
      </section>

      <p className="text-xs text-slate-400 dark:text-slate-500 leading-relaxed border-t border-slate-200 dark:border-gray-700 pt-3">
        The insights and observations in this report are for informational purposes only and are
        not financial, investment, tax, or legal advice. Make It Compound is not a financial
        advisor. Consider consulting a qualified professional before making financial decisions.
      </p>
    </div>
  );
}
