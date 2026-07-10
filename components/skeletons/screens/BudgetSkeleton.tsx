import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { BudgetCategoryCardSkeleton } from "../BudgetCategoryCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/budget: PageHeader + month picker, the collapsible
 * "Plan" panel (pay-period progress, monthly-income line, ready-to-assign
 * summary — bundled into one card, open by default), BudgetEditor group card
 * (4 category rows), CategoryTargetsPanel (sinking funds — 2 target rows +
 * add-target button).
 */
export function BudgetSkeleton() {
  return (
    <SkeletonScreen
      label="Loading budget"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-36" action />

      {/* "Plan" panel — pay-period progress, monthly-income line, and the
          ready-to-assign summary, bundled into one card (see fix for the
          3-stacked-cards audit finding). */}
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4">
          <Skeleton className="h-4 w-12" rounded="sm" />
          <Skeleton className="h-3 w-3" rounded="sm" tone="subtle" />
        </div>
        <div className="border-t border-stone-100 dark:border-white/8 px-5 pb-5 pt-4 space-y-4">
          {/* Pay-period row */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <Skeleton className="h-4 w-32" rounded="sm" />
              <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" />
            </div>
            <SkeletonProgressBar tone="subtle" />
            <Skeleton className="h-3 w-40 mt-2" rounded="sm" tone="subtle" />
          </div>
          {/* Monthly-income row */}
          <div className="flex items-center justify-between">
            <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={STAGGER} />
            <Skeleton className="h-5 w-20" rounded="sm" delay={STAGGER} />
          </div>
          {/* Ready-to-assign row */}
          <div>
            <div className="flex items-start justify-between mb-3">
              <Skeleton className="h-5 w-36" rounded="sm" delay={STAGGER * 2} />
              <Skeleton className="h-7 w-24" rounded="sm" delay={STAGGER * 2} />
            </div>
            <div className="flex gap-4">
              <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={STAGGER * 2} />
              <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={STAGGER * 2} />
            </div>
          </div>
        </div>
      </SkeletonCard>

      {/* BudgetEditor — category group card */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none overflow-hidden">
        <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-ink-750 border-b border-stone-100 dark:border-white/5">
          <Skeleton className="h-3 w-24" rounded="sm" />
          <Skeleton className="h-3 w-28" rounded="sm" />
        </div>
        <div className="divide-y divide-stone-50 dark:divide-white/8">
          {[0, 1, 2, 3].map((i) => (
            <BudgetCategoryCardSkeleton key={i} delay={i * STAGGER} />
          ))}
        </div>
      </div>

      {/* CategoryTargetsPanel — sinking fund targets */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8">
          <Skeleton className="h-4 w-32 mb-1" rounded="sm" />
          <Skeleton className="h-3 w-56" rounded="sm" tone="subtle" />
        </div>
        {[0, 1].map((i) => (
          <div key={i} className="px-6 py-4 border-b border-stone-50 dark:border-white/8 last:border-0">
            <div className="flex items-center justify-between mb-2">
              <Skeleton className="h-4 w-36" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
            <SkeletonProgressBar tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
        <div className="px-6 py-4">
          <Skeleton className="h-9 w-40 rounded-xl" tone="subtle" />
        </div>
      </div>
    </SkeletonScreen>
  );
}
