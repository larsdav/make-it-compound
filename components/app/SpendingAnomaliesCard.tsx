"use client";

import DismissibleAlertCard from "@/components/ui/DismissibleAlertCard";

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
  if (anomalies.length === 0) return null;

  // Storage key unchanged from the hand-rolled version — keeps existing
  // users' dismissals intact.
  const storageKey = `spending-spike-dismissed:${monthKey}`;

  return (
    <DismissibleAlertCard
      storageKey={storageKey}
      tone="warning"
      title="Where It Added Up This Month"
      icon={<span className="text-lg">📈</span>}
    >
      {anomalies.slice(0, 3).map((a) => (
        <div key={a.name} className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm">{a.icon}</span>
            <span className="text-sm text-warning dark:text-gold-light font-medium truncate">{a.name}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0 text-xs">
            <span className="text-warning dark:text-gold-light">{fmt(a.current)} this mo</span>
            <span className="text-warning/70 dark:text-gold-light/70">vs {fmt(Math.round(a.avg))} avg</span>
            <span className="font-bold text-rose-600 dark:text-rose-400">
              +{fmt(Math.round(a.current - a.avg))} · +{Math.round(a.pctOver)}%
            </span>
          </div>
        </div>
      ))}
    </DismissibleAlertCard>
  );
}
