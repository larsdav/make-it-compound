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
import { toast } from "sonner";
import { fetchJson } from "@/lib/fetch-json";
import { logClientError } from "@/lib/log-client";
import ShareReportButton from "@/components/app/ShareReportButton";
import { Skeleton } from "@/components/ui/skeleton";
import Card from "@/components/ui/Card";
import EmptyState from "@/components/ui/EmptyState";
import type { MonthlyReportListItem } from "@/schemas/api/responses";

type ListItem = MonthlyReportListItem;

interface FullReport {
  month:        string;
  label:        string;
  headline:     string;
  totalIncomeCents: number;
  totalSpentCents:  number;
  totalSavedCents:  number;
  safeToSpendCents: number | null;
  topCategories: Array<{ name: string; spentCents: number; budgetedCents: number; deltaCents: number }>;
  biggestWin:    { title: string; narrative: string } | null;
  goalProgress:  Array<{ title: string; currentCents: number; targetCents: number; percent: number }>;
  healthScore:   number | null;
  prevHealthScore: number | null;
  coachInsight:  string | null;
  nextMonthPreview: string;
  /** Method framing — name + deterministic summary line in the method the
   *  user was on when the report generated. Absent on legacy reports. */
  methodName?: string | null;
  methodSummary?: string | null;
  /** Whether category rows may show an over/under-budget verdict (classic users
   *  only). Absent on legacy reports → treated as true (all legacy = classic). */
  showBudgetComparison?: boolean;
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
      <Card bordered>
        <EmptyState
          icon={<span className="text-4xl" aria-hidden="true">📅</span>}
          title="No reports yet"
          description="Your first monthly report lands the 1st of next month — a full recap of income, spending, and goal progress."
        />
      </Card>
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
  const [loadError, setLoadError] = useState(false);

  async function toggle() {
    if (expanded) { setExpanded(false); return; }
    setExpanded(true);
    if (full) return;
    setLoadError(false);
    setLoading(true);
    try {
      // GET — bound with a timeout (stalled server can't pin the spinner) and
      // one retry to absorb a transient blip.
      const res = await fetchJson<FullReport>(`/api/reports/monthly/${item.month}`, {
        cache: "no-store",
        timeoutMs: 12_000,
        retries: 1,
      });
      if (!res.ok || !res.data) {
        setLoadError(true);
        toast.error("Could not load report details. Please try again.");
        return;
      }
      setFull(res.data);
    } catch (e) {
      logClientError("reports.load_detail_failed", e, { module: "reports.list" });
      setLoadError(true);
      toast.error("Could not load report details. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  const scoreColor = item.healthScore !== null
    ? item.healthScore >= 80 ? "text-emerald-600"
      : item.healthScore >= 60 ? "text-yellow-600"
      : item.healthScore >= 40 ? "text-orange-600"
      : "text-rose-600"
    : "text-gray-400";

  return (
    <li className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
      <button
        onClick={toggle}
        aria-expanded={expanded}
        className="w-full text-left p-5 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-brand-green uppercase tracking-wider mb-1">{item.label}</p>
            <p className="text-sm text-brand-black dark:text-ink-50 font-medium mb-2 leading-snug">{item.headline}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <span className="text-gray-500 dark:text-ink-50/65">Income <strong className="text-brand-black dark:text-ink-50">{fmt(item.totalIncomeCents)}</strong></span>
              <span className="text-gray-500 dark:text-ink-50/65">Spent <strong className="text-rose-600">{fmt(item.totalSpentCents)}</strong></span>
              <span className="text-gray-500 dark:text-ink-50/65">Saved <strong className="text-brand-green">{fmt(item.totalSavedCents)}</strong></span>
            </div>
          </div>
          <div className="shrink-0 text-right">
            {item.healthScore !== null && (
              <>
                <p className={`text-2xl font-bold ${scoreColor}`}>{item.healthScore}</p>
                <p className="text-[10px] text-gray-400 uppercase tracking-wider">/ 100</p>
              </>
            )}
          </div>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-stone-100 dark:border-white/8 px-5 py-5">
          {loading && (
            <div role="status" aria-busy="true" aria-label="Loading report" className="space-y-2.5">
              <Skeleton className="h-4 w-3/4" rounded="sm" tone="subtle" />
              <Skeleton className="h-4 w-full" rounded="sm" tone="subtle" delay={80} />
              <Skeleton className="h-4 w-5/6" rounded="sm" tone="subtle" delay={160} />
            </div>
          )}
          {!loading && full && <FullReportBody report={full} />}
          {!loading && !full && loadError && (
            <p className="text-sm text-rose-600 dark:text-rose-400">
              Could not load this report. <button className="underline" onClick={toggle}>Try Again</button>
            </p>
          )}
          {!loading && !full && !loadError && <p className="text-sm text-gray-400">Could not load this report.</p>}
          {/* An item only ever appears in this list when its report JSON
              already exists in R2 (listMonthlyReports), so the download link
              is always safe to offer — it doesn't depend on `full`/loadError,
              which only govern the inline detail view above. When the PDF
              itself isn't pre-rendered yet (hasPdf false), the route at this
              href renders it LAZILY on first download from that same JSON and
              caches it to R2 for next time; the label just tells the user
              which case they're in. A route failure (missing JSON / Browser
              Rendering unconfigured) surfaces as a normal failed download in
              the browser — no new UI needed here. */}
          <div className="mt-5 pt-4 border-t border-stone-100 dark:border-white/8 flex flex-wrap items-center gap-x-6 gap-y-3">
            <a
              href={`/api/reports/monthly/${item.month}/pdf`}
              className="inline-flex items-center gap-2 text-sm font-semibold text-brand-green hover:underline"
              download
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v12m0 0l-4-4m4 4l4-4M4 20h16" />
              </svg>
              {item.hasPdf ? "Download PDF" : "Generate PDF"}
            </a>
            {full && (
              <ShareReportButton
                label={full.label}
                totalSavedCents={full.totalSavedCents}
                totalIncomeCents={full.totalIncomeCents}
                safeToSpendCents={full.safeToSpendCents}
                biggestWinTitle={full.biggestWin?.title ?? null}
              />
            )}
          </div>
        </div>
      )}
    </li>
  );
}

function FullReportBody({ report }: { report: FullReport }) {
  return (
    <div className="space-y-5">
      {/* Method framing — names the budget method the report was generated
          under + its plan in that method's own terms. Legacy reports
          (pre-2026-06-12) have no framing and skip the section. */}
      {report.methodSummary && (
        <section className="rounded-xl bg-stone-50 dark:bg-ink-750 p-3.5">
          <p className="text-xs text-gray-600 dark:text-ink-50/80">
            {report.methodName && (
              <span className="font-semibold text-brand-black dark:text-ink-50">{report.methodName} · </span>
            )}
            {report.methodSummary}
          </p>
        </section>
      )}

      {report.topCategories.length > 0 && (
        <section>
          <h3 className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">Top Categories</h3>
          <ul className="divide-y divide-stone-100 dark:divide-white/8">
            {report.topCategories.map((c) => {
              // Over/under-budget verdict only for classic users with a real
              // per-category budget on this row. Method users (PYF/zero-based/
              // envelope/…) have no category budgets — show spend alone (matches
              // the email + PDF templates). `showBudgetComparison` defaults true
              // for legacy reports, which were all classic-framed.
              const showDelta = (report.showBudgetComparison ?? true) && c.budgetedCents > 0;
              const delta = c.deltaCents > 0
                ? `${fmt(c.deltaCents)} over budget`
                : `${fmt(-c.deltaCents)} under budget`;
              return (
                <li key={c.name} className="flex items-baseline justify-between py-2">
                  <span className="text-sm text-brand-black dark:text-ink-50">{c.name}</span>
                  <span className="text-sm text-right">
                    <strong className="text-brand-black dark:text-ink-50">{fmt(c.spentCents)}</strong>
                    {showDelta && <span className="block text-xs text-gray-400">{delta}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {report.biggestWin && (
        <section className="rounded-xl bg-brand-green dark:bg-pine-deep text-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wider opacity-85 mb-1">🎉 Win of the Month</p>
          <p className="text-sm font-bold mb-1">{report.biggestWin.title}</p>
          <p className="text-sm opacity-95">{report.biggestWin.narrative}</p>
        </section>
      )}

      {report.goalProgress.length > 0 && (
        <section>
          <h3 className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">Goal Progress</h3>
          <ul className="space-y-3">
            {report.goalProgress.map((g) => (
              <li key={g.title}>
                <div className="flex justify-between items-baseline mb-1">
                  <span className="text-sm font-medium text-brand-black dark:text-ink-50">{g.title}</span>
                  <span className="text-sm font-bold text-brand-green">{g.percent}%</span>
                </div>
                <p className="font-mono text-brand-green text-sm tracking-widest leading-none">{asciiBar(g.percent)}</p>
                <p className="text-xs text-gray-400 mt-0.5">{fmt(g.currentCents)} of {fmt(g.targetCents)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.coachInsight && (
        <section className="rounded-xl border-l-4 border-brand-gold bg-stone-50 dark:bg-ink-750 px-4 py-3">
          <p className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">Coach Insight</p>
          <p className="text-sm text-brand-black dark:text-ink-50">{report.coachInsight}</p>
        </section>
      )}

      <section>
        <h3 className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">Next Month</h3>
        <p className="text-sm text-brand-black dark:text-ink-50">{report.nextMonthPreview}</p>
      </section>

      <p className="text-xs text-gray-400 dark:text-ink-50/50 leading-relaxed border-t border-gray-200 dark:border-white/5 pt-3">
        The insights and observations in this report are for informational purposes only and are
        not financial, investment, tax, or legal advice. Make It Compound is not a financial
        advisor. Consider consulting a qualified professional before making financial decisions.
      </p>
    </div>
  );
}
