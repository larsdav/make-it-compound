import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/forecast: header lines, 4-stat grid, six week cards at
 * the real h-24 row height.
 */
export function ForecastSkeleton() {
  return (
    <SkeletonScreen
      label="Loading forecast"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div>
        <Skeleton className="h-3 w-24 mb-2" rounded="sm" />
        <Skeleton className="h-7 w-56" rounded="sm" />
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <StatCardSkeleton key={i} delay={i * STAGGER} />
        ))}
      </div>
      <div className="space-y-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div
            key={i}
            className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-24 px-5 py-4"
          >
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-32" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-4 w-24" rounded="sm" delay={i * STAGGER} />
            </div>
            <Skeleton className="h-3 w-48 mt-3" rounded="sm" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
