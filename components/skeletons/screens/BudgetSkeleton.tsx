import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { BudgetCategoryCardSkeleton } from "../BudgetCategoryCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/budget: PageHeader + month picker, PayPeriodCard (live
 * month only — always shown here as a best-effort), ReadyToAssign summary
 * card, BudgetEditor group card (4 category rows), CategoryTargetsPanel
 * (sinking funds — 2 target rows + add-target button).
 */
export function BudgetSkeleton() {
  return (
    <SkeletonScreen
      label="Loading budget"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-36" action />

      {/* PayPeriodCard — pay-period progress + days-until-next-pay */}
      <SkeletonCard className="p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3">
          <Skeleton className="h-4 w-32" rounded="sm" />
          <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" />
        </div>
        <SkeletonProgressBar tone="subtle" />
        <Skeleton className="h-3 w-40 mt-2" rounded="sm" tone="subtle" />
      </SkeletonCard>

      {/* ReadyToAssign — income / budgeted / remaining summary */}
      <SkeletonCard className="p-5">
        <div className="flex items-start justify-between mb-3">
          <Skeleton className="h-5 w-36" rounded="sm" />
          <Skeleton className="h-7 w-24" rounded="sm" />
        </div>
        <div className="flex gap-4">
          <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={STAGGER} />
          <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={STAGGER} />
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
