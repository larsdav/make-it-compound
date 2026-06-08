"use client";

import { useSyncExternalStore } from "react";

interface Anomaly {
  name: string;
  icon: string;
  color: string;
  current: number;
  avg: number;
  pctOver: number;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function SpendingAnomaliesCard({
  anomalies,
  monthKey,
}: {
  anomalies: Anomaly[];
  monthKey: string; // YYYY-MM — dismissal resets each month
}) {
  const storageKey = `spending-spike-dismissed:${monthKey}`;
  const dismissed = useSyncExternalStore(
    (cb) => { window.addEventListener("storage", cb); return () => window.removeEventListener("storage", cb); },
    () => localStorage.getItem(storageKey) === "1",
    () => false,
  );

  if (dismissed || anomalies.length === 0) return null;

  function dismiss() {
    localStorage.setItem(storageKey, "1");
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
  }

  return (
    <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl px-6 py-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-lg">📈</span>
          <p className="font-semibold text-amber-800 dark:text-amber-400">Where it added up this month</p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss this month's spending breakdown"
          className="text-amber-600 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-200 transition-colors p-1 -mr-1 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="space-y-2">
        {anomalies.slice(0, 3).map((a) => (
          <div key={a.name} className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm">{a.icon}</span>
              <span className="text-sm text-amber-900 dark:text-amber-300 font-medium truncate">{a.name}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0 text-xs">
              <span className="text-amber-700 dark:text-amber-400">{fmt(a.current)} this mo</span>
              <span className="text-amber-500 dark:text-amber-600">vs {fmt(Math.round(a.avg))} avg</span>
              <span className="font-bold text-rose-600">
                +{fmt(Math.round(a.current - a.avg))} · +{Math.round(a.pctOver)}%
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
