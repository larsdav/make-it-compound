import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/reports: PageHeader with description, FreedomHeroCard
 * (the large FI/debt-free projection card), then three report cards (month
 * label, headline, three metric chips, health ring).
 */
export function ReportsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading reports"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div className="mb-6" aria-hidden="true">
        <Skeleton className="h-3 w-16 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-44 mb-2" rounded="lg" />
        <Skeleton className="h-4 w-72" rounded="sm" tone="subtle" />
      </div>

      {/* FreedomHeroCard — large projection card with FI date, savings rate, slider */}
      <SkeletonCard className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <Skeleton className="h-3 w-28 mb-2" rounded="sm" tone="subtle" />
            <Skeleton className="h-8 w-48 mb-1.5" rounded="sm" />
            <Skeleton className="h-3 w-36" rounded="sm" tone="subtle" />
          </div>
          <Skeleton className="h-14 w-14 rounded-2xl shrink-0" tone="subtle" />
        </div>
        <div className="grid grid-cols-2 gap-3 mb-5">
          <div>
            <Skeleton className="h-3 w-20 mb-1.5" rounded="sm" tone="subtle" />
            <Skeleton className="h-5 w-16" rounded="sm" />
          </div>
          <div>
            <Skeleton className="h-3 w-20 mb-1.5" rounded="sm" tone="subtle" />
            <Skeleton className="h-5 w-20" rounded="sm" />
          </div>
        </div>
        <Skeleton className="h-2 w-full rounded-full" tone="subtle" />
      </SkeletonCard>

      {/* Report list — 3 cards (month label, headline, 3 metric chips, health ring) */}
      <ul className="space-y-3">
        {[0, 1, 2].map((i) => (
          <li key={i}>
            <SkeletonCard className="p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <Skeleton className="h-3 w-24 mb-2" rounded="sm" delay={i * STAGGER} />
                  <Skeleton className="h-4 w-3/4 mb-3" rounded="sm" delay={i * STAGGER} />
                  <div className="flex gap-4">
                    <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                    <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                    <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                  </div>
                </div>
                <Skeleton className="w-12 h-12" rounded="full" delay={i * STAGGER} />
              </div>
            </SkeletonCard>
          </li>
        ))}
      </ul>
    </SkeletonScreen>
  );
}
