import type { HTMLAttributes, ReactNode } from "react";
import Card from "@/components/ui/Card";

/**
 * Shared chrome for the five method-dashboard components
 * (components/dashboard/{custom,envelope,fifty-thirty-twenty,
 * pay-yourself-first,zero-based}/*Dashboard.tsx). Each dashboard is
 * intentionally its OWN component with its own logic/state/charts (per
 * CLAUDE.md — method dashboards are per-method by design); this only
 * normalizes the outer surface + the small "which method is this" label so
 * the five don't drift in visual weight. Never rebuilds a dashboard's
 * internals — the badge sits above whatever header content the dashboard
 * already renders.
 *
 * All `div` attributes pass through to the underlying `<Card>` (e.g.
 * `role="status"` + `aria-label` on the loading/failed states).
 */
export function MethodDashboardCard({
  children,
  className = "",
  ...rest
}: { children: ReactNode; className?: string } & HTMLAttributes<HTMLDivElement>) {
  return (
    <Card bordered className={`p-6 ${className}`} {...rest}>
      {children}
    </Card>
  );
}

/** Small eyebrow badge naming the active budget method — consistent
 *  placement/scale across all five dashboards (matches the app's eyebrow
 *  idiom: PageHeader's `eyebrow` prop). */
export function MethodBadge({ children }: { children: ReactNode }) {
  return (
    <p className="text-[11px] font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-3">
      {children}
    </p>
  );
}
