import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";
import { ClientCardSkeleton } from "../ClientCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /coach: PageHeader, 4-stat strip, clients table card with
 * header strip + five client rows. Also the segment-level fallback for
 * coach routes without their own loading.tsx.
 */
export function CoachDashboardSkeleton() {
  return (
    <SkeletonScreen
      label="Loading coach dashboard"
      className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      {/* Header — matches PageShell + PageHeader (eyebrow mb-1, h1 text-2xl, mb-6) */}
      <div className="mb-6">
        <Skeleton className="h-3 w-16 mb-1.5" rounded="sm" />
        <Skeleton className="h-7 w-48" rounded="sm" />
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        {[0, 1, 2, 3].map((i) => (
          <StatCardSkeleton key={i} delay={i * STAGGER} />
        ))}
      </div>

      {/* Clients table card */}
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm overflow-hidden">
        <div className="px-6 py-3 border-b border-stone-100 dark:border-dark-300">
          <Skeleton className="h-3 w-32" rounded="sm" />
        </div>
        <div className="divide-y divide-stone-100 dark:divide-dark-300">
          {[0, 1, 2, 3, 4].map((i) => (
            <ClientCardSkeleton key={i} delay={i * STAGGER} />
          ))}
        </div>
      </div>
    </SkeletonScreen>
  );
}
