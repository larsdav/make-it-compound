import { Skeleton, SkeletonProgressBar } from "@/components/ui/skeleton";

/**
 * Mirrors a BudgetEditor category row (px-6 py-4): icon + name + spent/limit
 * header line, h-1.5 progress bar, "left" sub-line. ~88px tall.
 */
export function BudgetCategoryCardSkeleton({ delay }: { delay?: number }) {
  return (
    <div className="px-6 py-4" aria-hidden="true">
      <div className="flex items-center justify-between mb-2 gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Skeleton className="w-6 h-6 rounded-lg shrink-0" delay={delay} />
          <Skeleton className="h-4 w-32" rounded="sm" delay={delay} />
        </div>
        <Skeleton className="h-4 w-28" rounded="sm" delay={delay} />
      </div>
      <SkeletonProgressBar className="h-1.5" tone="subtle" delay={delay} />
      <Skeleton className="h-3 w-20 mt-1.5" rounded="sm" tone="subtle" delay={delay} />
    </div>
  );
}
