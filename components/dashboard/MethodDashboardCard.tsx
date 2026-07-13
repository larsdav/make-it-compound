import type { HTMLAttributes, ReactNode } from "react";
import Link from "next/link";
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

/** Rows visible in a collapsed recent-transactions feed — matches the
 *  skeleton convention (5 transaction rows) so the loading wireframe and
 *  the loaded collapsed state agree. */
export const FEED_COLLAPSED_ROWS = 5;

/**
 * Collapse a month feed to its first FEED_COLLAPSED_ROWS rows, preserving
 * order. `pin` keeps a row visible past the fold even while collapsed —
 * PYF pins flagged rows so a coach-review flag never hides behind the
 * expander (flagging is the feed's one action; the transactions page has
 * no flag affordance).
 */
export function collapseFeed<T>(rows: T[], expanded: boolean, pin?: (row: T) => boolean): T[] {
  if (expanded || rows.length <= FEED_COLLAPSED_ROWS) return rows;
  return rows.filter((row, i) => i < FEED_COLLAPSED_ROWS || (pin ? pin(row) : false));
}

/**
 * Footer under a method dashboard's recent-transactions feed: the
 * expand/collapse toggle (rendered only when rows are actually hidden or the
 * feed is expanded) plus the escape hatch to the full ledger page. The count
 * is the fetched feed (month-scoped, API-capped), not the whole ledger —
 * /app/transactions is the real "all".
 */
export function FeedFooter({
  total,
  shownCount,
  expanded,
  onToggle,
}: {
  total: number;
  shownCount: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const collapsible = expanded || shownCount < total;
  return (
    <div className="mt-3 flex items-center justify-between gap-3">
      {collapsible ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors min-h-[32px]"
        >
          {expanded ? "Show less ▴" : `Show all this month (${total}) ▾`}
        </button>
      ) : (
        <span />
      )}
      <Link
        href="/app/transactions"
        className="text-xs font-semibold text-brand-green dark:text-mint hover:underline min-h-[32px] inline-flex items-center"
      >
        View all transactions →
      </Link>
    </div>
  );
}
