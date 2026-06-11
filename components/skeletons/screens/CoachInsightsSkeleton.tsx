import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /coach/insights: PageHeader, 4-stat grid, budget-health
 * histogram card (3 progress rows), top-merchants card (5 merchant rows).
 */
export function CoachInsightsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading insights"
      className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-48" />

      {/* 4-stat headline grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {[0, 1, 2, 3].map((i) => (
          <StatCardSkeleton key={i} trend delay={i * STAGGER} />
        ))}
      </div>

      {/* Budget health histogram card */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-4 w-32 mb-1" rounded="sm" />
        <Skeleton className="h-3 w-64 mb-4" rounded="sm" tone="subtle" />
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i}>
              <div className="flex items-baseline justify-between mb-1">
                <Skeleton className="h-3 w-24" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-16" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <SkeletonProgressBar tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Top merchants card */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-4 w-44 mb-1" rounded="sm" />
        <Skeleton className="h-3 w-72 mb-4" rounded="sm" tone="subtle" />
        <div className="space-y-0">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-baseline justify-between py-2.5 border-t border-stone-100 dark:border-white/8 first:border-t-0">
              <Skeleton className="h-3 w-36" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>
    </SkeletonScreen>
  );
}
