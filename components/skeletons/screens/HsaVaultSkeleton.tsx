import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/hsa: header + "Add expense" action, the headline stat
 * band (3 tiles + a context line), a download-packet row, then ~5 claim
 * rows (service date + provider on the left, amount on the right).
 */
export function HsaVaultSkeleton() {
  return (
    <SkeletonScreen
      label="Loading HSA vault"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Skeleton className="h-3 w-20 mb-2" rounded="sm" />
          <Skeleton className="h-7 w-44" rounded="sm" />
          <Skeleton className="h-3 w-80 mt-2" rounded="sm" tone="subtle" />
        </div>
        <Skeleton className="h-9 w-32 shrink-0" rounded="sm" />
      </div>

      {/* Headline stat band */}
      <SkeletonCard className="p-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-2.5 w-24" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-8 w-20" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
        <Skeleton className="h-3 w-64 mt-4" rounded="sm" tone="subtle" />
      </SkeletonCard>

      {/* Download packet row */}
      <div className="flex justify-end">
        <Skeleton className="h-8 w-40" rounded="sm" />
      </div>

      {/* Claims list */}
      <div className="space-y-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm h-16 px-5 py-3 flex items-center justify-between gap-3"
          >
            <div className="min-w-0 space-y-1.5">
              <Skeleton className="h-3.5 w-40" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-2.5 w-28" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
            <Skeleton className="h-4 w-16 shrink-0" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
