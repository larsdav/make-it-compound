import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { BudgetCategoryCardSkeleton } from "../BudgetCategoryCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/budget: PageHeader, rollover/health summary card, then
 * a group card (header strip + four category envelope rows — a typical
 * budget's count, matching the BudgetEditor group layout).
 */
export function BudgetSkeleton() {
  return (
    <SkeletonScreen
      label="Loading budget"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-36" />

      {/* Budget health / rollover summary */}
      <Skeleton className="h-24 rounded-2xl" tone="subtle" />

      {/* Category group card */}
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none overflow-hidden">
        <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-dark-600 border-b border-stone-100 dark:border-dark-200">
          <Skeleton className="h-3 w-24" rounded="sm" />
          <Skeleton className="h-3 w-28" rounded="sm" />
        </div>
        <div className="divide-y divide-stone-50 dark:divide-dark-300">
          {[0, 1, 2, 3].map((i) => (
            <BudgetCategoryCardSkeleton key={i} delay={i * STAGGER} />
          ))}
        </div>
      </div>

      {/* Add-category affordance */}
      <Skeleton className="h-10 w-44 rounded-xl" tone="subtle" />
    </SkeletonScreen>
  );
}
