import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/retirement: header + description lines, combined
 * projection card (3-stat grid + footnote lines), then two per-account
 * sections with 3 and 2 holding rows.
 */
export function RetirementSkeleton() {
  return (
    <SkeletonScreen
      label="Loading retirement projections"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6"
    >
      <div>
        <Skeleton className="h-2.5 w-16 mb-1 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-56 mb-2" rounded="lg" />
        <Skeleton className="h-3 w-full max-w-lg" rounded="sm" tone="subtle" />
        <Skeleton className="h-3 w-3/4 max-w-md mt-1" rounded="sm" tone="subtle" />
      </div>

      {/* Combined projection card */}
      <SkeletonCard className="p-5">
        <div className="flex items-baseline justify-between mb-4">
          <Skeleton className="h-3 w-40" rounded="sm" />
          <Skeleton className="h-3 w-32" rounded="sm" tone="subtle" />
        </div>
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="bg-stone-50 dark:bg-dark-600/60 rounded-xl p-3 sm:p-4 text-center space-y-2">
              <Skeleton className="h-2.5 w-12 mx-auto" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-7 w-20 mx-auto" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-2.5 w-24 mx-auto" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>
        <div className="mt-4 space-y-1">
          <Skeleton className="h-2 w-full" rounded="sm" tone="subtle" />
          <Skeleton className="h-2 w-5/6" rounded="sm" tone="subtle" />
        </div>
      </SkeletonCard>

      {/* Per-account sections */}
      <div className="space-y-4">
        {[3, 2].map((holdingCount, i) => (
          <SkeletonCard key={i} className="p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="min-w-0 space-y-1.5">
                <Skeleton className="h-3.5 w-40" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-2.5 w-56" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
            </div>
            <ul className="space-y-2">
              {Array.from({ length: holdingCount }, (_, j) => (
                <li key={j} className="bg-stone-50 dark:bg-dark-600/60 rounded-xl p-3">
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-32" rounded="sm" delay={j * STAGGER} />
                    <Skeleton className="h-2.5 w-44" rounded="sm" tone="subtle" delay={j * STAGGER} />
                    <Skeleton className="h-2 w-36" rounded="sm" tone="subtle" delay={j * STAGGER} />
                  </div>
                </li>
              ))}
            </ul>
          </SkeletonCard>
        ))}
      </div>
    </SkeletonScreen>
  );
}
