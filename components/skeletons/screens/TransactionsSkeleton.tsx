import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/transactions: header + action, filter strip (month /
 * account / search), totals strip, toolbar, then date-grouped row cards —
 * a 5-row group and a 3-row group, a realistic first viewport.
 */
export function TransactionsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading transactions"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8"
    >
      <PageHeaderSkeleton titleWidth="w-52" action />

      {/* Filters strip — month picker, account dropdown, search */}
      <div className="flex flex-wrap gap-2 mb-3">
        <Skeleton className="h-10 w-40 rounded-xl" tone="subtle" />
        <Skeleton className="h-10 w-40 rounded-xl" tone="subtle" />
        <Skeleton className="h-10 flex-1 min-w-[180px] rounded-xl" tone="subtle" />
      </div>

      {/* Totals strip */}
      <div className="grid grid-cols-2 gap-3 mb-6">
        <Skeleton className="h-16 rounded-2xl" tone="subtle" />
        <Skeleton className="h-16 rounded-2xl" tone="subtle" />
      </div>

      {/* Action toolbar */}
      <div className="flex gap-2 mb-4">
        <Skeleton className="h-9 w-36 rounded-xl" tone="subtle" />
        <Skeleton className="h-9 w-24 rounded-xl" tone="subtle" />
      </div>

      {/* Date-grouped transaction rows */}
      <div className="space-y-6">
        {[5, 3].map((rows, g) => (
          <div key={g}>
            <div className="flex items-center gap-3 mb-3">
              <Skeleton className="h-3 w-28" rounded="sm" />
              <div className="flex-1 h-px bg-stone-200 dark:bg-dark-500" />
              <Skeleton className="h-3 w-16" rounded="sm" tone="subtle" />
            </div>
            <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm dark:shadow-none divide-y divide-stone-50 dark:divide-dark-300 overflow-hidden">
              {Array.from({ length: rows }, (_, i) => (
                <TransactionRowSkeleton key={i} delay={(g * 5 + i) * STAGGER} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
