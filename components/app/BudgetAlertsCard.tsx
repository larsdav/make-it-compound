"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";

interface AlertItem {
  categoryId: string;
  name: string;
  icon: string;
  spent: number;
  limit: number;
  pct: number;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function BudgetAlertsCard({
  alerts,
  monthKey,
}: {
  alerts: AlertItem[];
  monthKey: string; // YYYY-MM — dismissal resets each month
}) {
  const storageKey = `budget-alert-dismissed:${monthKey}`;
  const dismissed = useSyncExternalStore(
    (cb) => { window.addEventListener("storage", cb); return () => window.removeEventListener("storage", cb); },
    () => localStorage.getItem(storageKey) === "1",
    () => false,
  );

  if (dismissed || alerts.length === 0) return null;

  function dismiss() {
    localStorage.setItem(storageKey, "1");
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
  }

  return (
    <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl px-5 py-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
          <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Budget alert</p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss budget alert"
          className="text-amber-600 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-200 transition-colors p-1 -mr-1 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="space-y-2">
        {alerts.map((c) => (
          <div key={c.categoryId} className="flex items-center justify-between gap-4">
            <span className="text-sm text-amber-800 dark:text-amber-300">
              {c.icon} {c.name}
            </span>
            <div className="flex items-center gap-2">
              {/* Overspent rows get a one-tap path into the cover flow on the
                  budget page (deep-link opens the modal pre-targeted). */}
              {c.pct > 1 && (
                <Link
                  href={`/app/budget?cover=${c.categoryId}`}
                  className="text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline"
                >
                  Cover →
                </Link>
              )}
              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                c.pct > 1
                  ? "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-400"
                  : "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400"
              }`}>
                {c.pct > 1 ? "Over" : `${Math.round(c.pct * 100)}%`} · {fmt(c.spent)} / {fmt(c.limit)}
              </span>
            </div>
          </div>
        ))}
      </div>
      <Link href="/app/budget" className="inline-block mt-3 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline">
        View budget →
      </Link>
    </div>
  );
}
