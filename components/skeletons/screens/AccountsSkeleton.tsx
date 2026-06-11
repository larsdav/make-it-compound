import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { AccountCardSkeleton } from "../AccountCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/accounts: header, 3-stat grid (net worth / assets /
 * debt), connect-bank pill, two institution group cards with two account
 * rows each.
 */
export function AccountsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading accounts"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div className="space-y-2">
        <Skeleton className="h-3 w-24" rounded="sm" />
        <Skeleton className="h-7 w-44" rounded="sm" />
      </div>

      {/* 3-stat grid (NetWorth / Assets / Debt) */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="bg-stone-100 dark:bg-dark-600 rounded-2xl px-3 py-3 sm:px-5 sm:py-4 h-[60px] sm:h-[80px]"
          >
            <Skeleton className="h-2.5 w-12 mb-2" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-4 sm:h-5 w-16" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </div>

      {/* Connect-bank pill */}
      <div className="flex justify-end">
        <Skeleton className="h-8 w-40 rounded-xl" tone="subtle" />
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
