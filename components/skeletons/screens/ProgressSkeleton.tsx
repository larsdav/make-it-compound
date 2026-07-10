import { Skeleton, SkeletonCard, SkeletonAmount } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/progress: PageHeader (eyebrow + title + "Member since"
 * subline), the score card (big number, delta chip, sparkline), a 2-card
 * streaks row (weeks in the green / months under budget with a 12-cell
 * strip), a badge shelf grouped into three category sections, and the
 * recent-wins list.
 */
export function ProgressSkeleton() {
  return (
    <SkeletonScreen
      label="Loading progress"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      {/* Header — eyebrow + h1 + "Member since" subline */}
      <div className="mb-6" aria-hidden="true">
        <Skeleton className="h-3 w-16 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-32 mb-2" rounded="lg" />
        <Skeleton className="h-4 w-48" rounded="sm" tone="subtle" />
      </div>

      {/* Score card — label, big number + delta chip, sparkline */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-3 w-32 mb-3" rounded="sm" tone="subtle" />
        <div className="flex items-center gap-3 mb-5">
          <SkeletonAmount className="w-16" />
          <Skeleton className="h-5 w-24 rounded-full" tone="subtle" />
        </div>
        <Skeleton className="h-16 w-full" rounded="lg" tone="subtle" />
      </SkeletonCard>

      {/* Streaks row — weeks in the green / months under budget */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <SkeletonCard className="p-5">
          <Skeleton className="h-3 w-32 mb-3" rounded="sm" tone="subtle" />
          <Skeleton className="h-8 w-16 mb-2" rounded="sm" />
          <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" />
        </SkeletonCard>
        <SkeletonCard className="p-5">
          <Skeleton className="h-3 w-36 mb-3" rounded="sm" tone="subtle" />
          <Skeleton className="h-8 w-16 mb-3" rounded="sm" />
          <div className="grid grid-cols-12 gap-1">
            {Array.from({ length: 12 }, (_, i) => (
              <Skeleton key={i} className="aspect-square" rounded="sm" tone="subtle" delay={i * 30} />
            ))}
          </div>
        </SkeletonCard>
      </div>

      {/* Badge shelf — "Badges" + three category sections of tiles */}
      <div>
        <Skeleton className="h-5 w-20 mb-4" rounded="sm" />
        <div className="space-y-5">
          {[0, 1, 2].map((section) => (
            <div key={section}>
              <Skeleton className="h-3 w-24 mb-3" rounded="sm" tone="subtle" />
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {[0, 1, 2].map((i) => (
                  <SkeletonCard key={i} className="p-4 flex flex-col items-center text-center gap-2">
                    <Skeleton className="h-8 w-8" rounded="full" delay={(section * 3 + i) * STAGGER} />
                    <Skeleton className="h-3 w-16" rounded="sm" delay={(section * 3 + i) * STAGGER} />
                    <Skeleton className="h-2.5 w-20" rounded="sm" tone="subtle" delay={(section * 3 + i) * STAGGER} />
                  </SkeletonCard>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Recent wins */}
      <div>
        <Skeleton className="h-5 w-28 mb-4" rounded="sm" />
        <SkeletonCard className="p-0 divide-y divide-stone-100 dark:divide-white/8 overflow-hidden">
          {[0, 1, 2].map((i) => (
            <div key={i} className="p-4 flex items-start gap-3">
              <Skeleton className="h-8 w-8 shrink-0" rounded="full" delay={i * STAGGER} />
              <div className="flex-1">
                <Skeleton className="h-4 w-40 mb-1.5" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-full mb-1" rounded="sm" tone="subtle" delay={i * STAGGER} />
                <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
            </div>
          ))}
        </SkeletonCard>
      </div>
    </SkeletonScreen>
  );
}
