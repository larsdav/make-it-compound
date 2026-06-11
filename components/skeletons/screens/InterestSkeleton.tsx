import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/interest: header lines, 3-stat grid, biggest-culprit
 * callout, per-account breakdown card (three rows with mini progress bars),
 * chart block, recent-list block.
 */
export function InterestSkeleton() {
  return (
    <SkeletonScreen
      label="Loading interest"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div>
        <Skeleton className="h-3 w-20 mb-2" rounded="sm" />
        <Skeleton className="h-7 w-64" rounded="sm" />
        <Skeleton className="h-3 w-80 mt-2" rounded="sm" tone="subtle" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <StatCardSkeleton key={i} trend delay={i * STAGGER} />
        ))}
      </div>
      <Skeleton className="h-20 rounded-2xl" tone="subtle" />
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="h-12 border-b border-stone-100 dark:border-dark-300" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="px-5 py-3 border-b border-stone-50 dark:border-dark-300 last:border-0">
            <div className="flex items-center gap-3 mb-1.5">
              <div className="flex-1">
                <Skeleton className="h-3 w-40 mb-1.5" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-2.5 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-3 w-16" rounded="sm" delay={i * STAGGER} />
            </div>
            <SkeletonProgressBar className="h-1" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>
      <Skeleton className="h-44 rounded-2xl" tone="subtle" />
      <Skeleton className="h-64 rounded-2xl" tone="subtle" />
    </SkeletonScreen>
  );
}
