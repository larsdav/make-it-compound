import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /coach/settings/methodology: PageHeader + back link, the
 * 4-card default-method radio grid, the client-choice toggle card, and the
 * save button row.
 */
export function CoachMethodologySkeleton() {
  return (
    <SkeletonScreen
      label="Loading methodology settings"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      {/* PageHeader + back link */}
      <div className="mb-6">
        <Skeleton className="h-3 w-24 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-36" rounded="lg" />
      </div>
      <Skeleton className="h-4 w-24 mb-8" rounded="sm" tone="subtle" />

      {/* Default method radio grid */}
      <SkeletonCard className="p-6 mb-6">
        <Skeleton className="h-4 w-56 mb-1.5" rounded="sm" delay={STAGGER} />
        <Skeleton className="h-3 w-80 mb-4" rounded="sm" tone="subtle" delay={STAGGER} />
        <div className="grid sm:grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 w-full rounded-2xl" tone="subtle" delay={STAGGER * (i + 1)} />
          ))}
        </div>
      </SkeletonCard>

      {/* Client-choice toggle */}
      <SkeletonCard className="p-6 mb-6">
        <div className="flex items-center justify-between">
          <div>
            <Skeleton className="h-4 w-64 mb-1.5" rounded="sm" delay={STAGGER * 5} />
            <Skeleton className="h-3 w-80" rounded="sm" tone="subtle" delay={STAGGER * 5} />
          </div>
          <Skeleton className="h-7 w-12 rounded-full" tone="subtle" delay={STAGGER * 5} />
        </div>
      </SkeletonCard>

      {/* Save row */}
      <div className="flex justify-end">
        <Skeleton className="h-11 w-36 rounded-xl" tone="subtle" delay={STAGGER * 6} />
      </div>
    </SkeletonScreen>
  );
}
