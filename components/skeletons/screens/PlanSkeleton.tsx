import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/plan (the FIRE plan): header, the gradient hero band
 * (headline date + a progress bar + a 3-tile stat row), the "What if…"
 * panel (3 lever rows), the contribution-waterfall card (~5 step rows), and
 * a settings section bar. Mirrors the loaded layout so content fills in
 * rather than swapping a different-looking UI.
 */
export function PlanSkeleton() {
  return (
    <SkeletonScreen
      label="Loading your FIRE plan"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Skeleton className="h-3 w-20 mb-2" rounded="sm" />
          <Skeleton className="h-7 w-40" rounded="sm" />
          <Skeleton className="h-3 w-72 mt-2" rounded="sm" tone="subtle" />
        </div>
      </div>

      {/* Hero band */}
      <div className="rounded-2xl bg-stone-100 dark:bg-ink-750 p-6 sm:p-8 space-y-5">
        <Skeleton className="h-3 w-52" rounded="sm" tone="subtle" />
        <div>
          <Skeleton className="h-3 w-28 mb-2" rounded="sm" tone="subtle" />
          <Skeleton className="h-10 w-64" rounded="sm" />
        </div>
        <Skeleton className="h-2 w-full" rounded="full" />
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-xl bg-white/40 dark:bg-white/5 px-3 py-2.5 space-y-2">
              <Skeleton className="h-2.5 w-16" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-5 w-20" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </div>

      {/* What-if panel */}
      <SkeletonCard className="p-5 space-y-5">
        <Skeleton className="h-4 w-40" rounded="sm" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-2">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3 w-44" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-3 w-20" rounded="sm" delay={i * STAGGER} />
            </div>
            <Skeleton className="h-2 w-full" rounded="full" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>

      {/* Contribution waterfall */}
      <SkeletonCard className="p-5 space-y-4">
        <Skeleton className="h-4 w-52" rounded="sm" />
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Skeleton className="h-3 w-32" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-24" rounded="sm" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-2 w-full" rounded="full" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Plan settings bar */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 h-14 px-5 flex items-center justify-between">
        <Skeleton className="h-3.5 w-32" rounded="sm" />
        <Skeleton className="h-4 w-4" rounded="sm" />
      </div>
    </SkeletonScreen>
  );
}
