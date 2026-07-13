import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app (app/(app)/app/page.tsx): PageHeader, 3-col stat strip,
 * budget-health + insight two-col, charts row, budget bar, top-spending +
 * goals two-col, recent-transactions card with five rows. The most-seen
 * skeleton on web — keep in lockstep with the real dashboard.
 */
export function DashboardSkeleton() {
  return (
    <SkeletonScreen
      label="Loading dashboard"
      className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-32" />

      {/* DashboardStatStrip — 3-col stat row */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-stone-100 dark:divide-white/8">
        {[0, 1, 2].map((i) => (
          <div key={i} className="px-5 py-4 sm:py-5 space-y-2">
            <Skeleton className="h-2.5 w-16" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-8 w-32" delay={i * STAGGER} />
            {/* Third cell carries the month-pace meter + a second caption line. */}
            {i === 2 && <Skeleton className="h-2 w-full" rounded="full" tone="subtle" delay={i * STAGGER} />}
            <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
            {i === 2 && <Skeleton className="h-3 w-32" rounded="sm" tone="subtle" delay={i * STAGGER} />}
          </div>
        ))}
      </div>

      {/* BudgetHealth + SpendingInsight two-col */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Skeleton className="h-32 rounded-2xl" tone="subtle" />
        <Skeleton className="h-32 rounded-2xl" tone="subtle" />
      </div>

      {/* Charts row — net worth history + cash flow (heights match the real charts) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Skeleton className="h-64 rounded-2xl" tone="subtle" />
        <Skeleton className="h-64 rounded-2xl" tone="subtle" />
      </div>

      {/* Budget bar card */}
      <Skeleton className="h-28 rounded-2xl" tone="subtle" />

      {/* Top spending + goals two-col */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Skeleton className="h-56 rounded-2xl" tone="subtle" />
        <Skeleton className="h-56 rounded-2xl" tone="subtle" />
      </div>

      {/* Recent transactions list */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none">
        <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8">
          <Skeleton className="h-4 w-40" rounded="sm" />
        </div>
        <div className="divide-y divide-stone-100 dark:divide-white/8">
          {[0, 1, 2, 3, 4].map((i) => (
            <TransactionRowSkeleton key={i} className="px-6" delay={i * STAGGER} />
          ))}
        </div>
      </div>
    </SkeletonScreen>
  );
}
