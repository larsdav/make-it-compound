"use client";

import Link from "next/link";
import DismissibleAlertCard from "@/components/ui/DismissibleAlertCard";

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
  if (alerts.length === 0) return null;

  // Storage key unchanged from the hand-rolled version — keeps existing
  // users' dismissals intact.
  const storageKey = `budget-alert-dismissed:${monthKey}`;

  return (
    <DismissibleAlertCard
      storageKey={storageKey}
      tone="warning"
      title="Budget alert"
      icon={
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
        </svg>
      }
      footer={
        <Link href="/app/budget" className="text-xs font-semibold text-warning dark:text-gold-light hover:underline">
          View budget →
        </Link>
      }
    >
      {alerts.map((c) => (
        <div key={c.categoryId} className="flex items-center justify-between gap-4">
          <span className="text-sm text-warning dark:text-gold-light">
            {c.icon} {c.name}
          </span>
          <div className="flex items-center gap-2">
            {/* Overspent rows get a one-tap path into the cover flow on the
                budget page (deep-link opens the modal pre-targeted). */}
            {c.pct > 1 && (
              <Link
                href={`/app/budget?cover=${c.categoryId}`}
                className="text-xs font-semibold text-warning dark:text-gold-light hover:underline"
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
    </DismissibleAlertCard>
  );
}
