import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { AccountCardSkeleton } from "../AccountCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/accounts: PageHeader, then the stat cluster (1 featured
 * net-worth card with sparkline + 2-col Assets/Debt grid), then two
 * institution group cards with two account rows each.
 */
export function AccountsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading accounts"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-44" />

      {/* Stat cluster: featured net-worth card + 2-col grid */}
      <div className="space-y-2 sm:space-y-3">
        {/* Featured net-worth card */}
        <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none px-4 py-4 sm:px-5 flex items-center justify-between gap-4">
          <div>
            <Skeleton className="h-2.5 w-16 mb-1" rounded="sm" tone="subtle" />
            <Skeleton className="h-8 w-28 mb-1" rounded="sm" />
            <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" />
          </div>
          <Skeleton className="h-11 w-28 rounded-lg shrink-0 hidden sm:block" tone="subtle" />
        </div>

        {/* 2-col Assets / Debt */}
        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none px-3 py-3 sm:px-5 sm:py-4"
            >
              <Skeleton className="h-2.5 w-16 mb-1" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-5 sm:h-6 w-20" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </div>

      {/* Account institution group cards */}
      {[0, 1].map((g) => (
        <div
          key={g}
          className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none overflow-hidden"
        >
          <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-dark-300">
            <div className="flex items-center gap-3">
              <Skeleton className="w-9 h-9 rounded-xl" tone="subtle" delay={g * STAGGER} />
              <Skeleton className="h-4 w-32" rounded="sm" delay={g * STAGGER} />
            </div>
            <Skeleton className="h-4 w-20" rounded="sm" delay={g * STAGGER} />
          </div>
          <div className="divide-y divide-stone-50 dark:divide-dark-300">
            {[0, 1].map((i) => (
              <AccountCardSkeleton key={i} delay={(g * 2 + i) * STAGGER} />
            ))}
          </div>
        </div>
      ))}
    </SkeletonScreen>
  );
}
