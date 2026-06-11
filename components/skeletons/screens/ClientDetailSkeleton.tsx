import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /coach/clients/[id]: two-column layout — session-brief card,
 * back link + client name, 4-stat snapshot grid, and snapshot detail card
 * in the main column; four aside panels (action items / proposals / cadence
 * / messages).
 */
export function ClientDetailSkeleton() {
  return (
    <SkeletonScreen
      label="Loading client"
      className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      {/* Main column — session brief card + client snapshot */}
      <div className="min-w-0">
        <SkeletonCard className="p-6 mb-6">
          <Skeleton className="h-3 w-24 mb-3" rounded="sm" tone="subtle" />
          <Skeleton className="h-4 w-full mb-2" rounded="sm" />
          <Skeleton className="h-4 w-3/4" rounded="sm" />
        </SkeletonCard>

        {/* Back link + client name header */}
        <div className="mb-6">
          <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" />
          <Skeleton className="h-7 w-56" rounded="sm" />
        </div>

        {/* Snapshot stat cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-6">
          {[0, 1, 2, 3].map((i) => (
            <StatCardSkeleton key={i} delay={i * STAGGER} />
          ))}
        </div>

        {/* Snapshot detail card */}
        <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm overflow-hidden">
          <div className="px-6 py-3 border-b border-stone-100 dark:border-dark-300">
            <Skeleton className="h-3 w-32" rounded="sm" />
          </div>
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="px-6 py-4 border-t border-stone-100 dark:border-dark-300 flex items-center gap-4"
            >
              <Skeleton className="h-4 flex-1" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-4 w-24" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </div>

      {/* Aside — action items / proposals / cadence / messages panels */}
      <aside className="space-y-4">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonCard key={i} className="p-6">
            <Skeleton className="h-3 w-28 mb-4" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-4 w-full mb-2" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-4 w-2/3" rounded="sm" delay={i * STAGGER} />
          </SkeletonCard>
        ))}
      </aside>
    </SkeletonScreen>
  );
}
