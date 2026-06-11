import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /coach/insights: header, 4-stat strip, list card with five
 * bullet rows.
 */
export function CoachInsightsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading insights"
      className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      <header className="mb-6">
        <Skeleton className="h-3 w-16 mb-1.5" rounded="sm" />
        <Skeleton className="h-7 w-64" rounded="sm" />
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        {[0, 1, 2, 3].map((i) => (
          <StatCardSkeleton key={i} delay={i * STAGGER} />
        ))}
      </div>

      <div className="bg-white dark:bg-dark-700 rounded-2xl p-6 mb-6 shadow-sm">
        <Skeleton className="h-4 w-40 mb-4" rounded="sm" />
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-3 w-3" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-3 flex-1" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-3 w-16" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </div>
    </SkeletonScreen>
  );
}
