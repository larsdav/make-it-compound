"use client";

/**
 * Dashboard insight card. Polls `/api/insights/latest` on mount, displays
 * a single AI-generated paragraph, and lets the user dismiss it for the
 * current week. Dismissed state is server-side (KV); no localStorage so
 * the UX is consistent across devices.
 */

import { useEffect, useState } from "react";

type InsightType = "spending" | "savings" | "debt" | "wins" | "general";

interface Insight {
  insight:     string;
  insightType: InsightType;
  generatedAt: string;
  dismissed:   boolean;
}

const ACCENT: Record<InsightType, string> = {
  spending: "bg-amber-50 border-amber-200 text-amber-900",
  savings:  "bg-emerald-50 border-emerald-200 text-emerald-900",
  debt:     "bg-rose-50 border-rose-200 text-rose-900",
  wins:     "bg-brand-green-light border-brand-green/20 text-brand-green",
  general:  "bg-stone-50 border-stone-200 text-brand-black",
};

const ICON: Record<InsightType, string> = {
  spending: "💸", savings: "🌱", debt: "🎯", wins: "🏆", general: "💡",
};

export function SpendingInsightCard() {
  const [data, setData]       = useState<Insight | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/insights/latest", { cache: "no-store" });
        if (!res.ok) throw new Error("fetch_failed");
        const json = (await res.json()) as Insight;
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  async function dismiss() {
    if (!data) return;
    setData({ ...data, dismissed: true });
    await fetch("/api/insights/latest", { method: "DELETE" }).catch(() => undefined);
  }

  if (loading) {
    return (
      <div className="rounded-2xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-5 sm:p-6 animate-pulse h-full min-h-[140px]">
        <div className="h-4 w-24 bg-stone-200 dark:bg-gray-700 rounded mb-3" />
        <div className="h-3 w-full bg-stone-200 dark:bg-gray-700 rounded mb-2" />
        <div className="h-3 w-4/5 bg-stone-200 dark:bg-gray-700 rounded" />
      </div>
    );
  }

  // Render an empty-state card (not nothing) so the dashboard grid keeps
  // its layout. Dashed border + neutral copy signals "no data yet".
  if (error || !data) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 dark:border-gray-700 bg-transparent p-5 sm:p-6 h-full flex items-center justify-center text-center">
        <p className="text-xs text-slate-500 dark:text-slate-400">Your first insight lands once your transactions sync.</p>
      </div>
    );
  }

  if (data.dismissed) {
    return (
      <div className="rounded-2xl border border-dashed border-stone-300 dark:border-gray-700 bg-transparent p-5 sm:p-6 h-full flex items-center justify-center text-center">
        <p className="text-xs text-slate-500 dark:text-slate-400">See your next insight Friday.</p>
      </div>
    );
  }

  return (
    <article
      aria-labelledby="insight-heading"
      className={`relative rounded-2xl border p-5 sm:p-6 h-full overflow-hidden ${ACCENT[data.insightType]} dark:bg-gray-900 dark:border-gray-700 dark:text-slate-200`}
    >
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss this insight"
        className="absolute top-2 right-2 w-11 h-11 grid place-items-center text-base opacity-50 hover:opacity-100 focus:outline-none focus:opacity-100 focus:ring-2 focus:ring-current rounded-lg transition-opacity"
      >
        <span aria-hidden="true">✕</span>
      </button>
      <div className="flex items-start gap-3 sm:gap-4 pr-8">
        <span className="text-2xl sm:text-3xl shrink-0 leading-none" aria-hidden="true">{ICON[data.insightType]}</span>
        <div className="flex-1 min-w-0">
          <p id="insight-heading" className="text-[11px] sm:text-xs font-bold uppercase tracking-widest opacity-70 mb-1.5">
            This week&apos;s insight
          </p>
          <p className="text-sm leading-relaxed line-clamp-5">{data.insight}</p>
        </div>
      </div>
    </article>
  );
}
