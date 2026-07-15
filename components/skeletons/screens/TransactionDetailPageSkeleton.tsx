import { Skeleton, SkeletonAvatar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/transactions/[id]: back link + header, a centered hero
 * (avatar, big amount, merchant name, date line), then the details/
 * category/history/note cards and the one-off + delete action row — the
 * same section order TransactionDetailClient renders once loaded.
 */
export function TransactionDetailPageSkeleton() {
  return (
    <SkeletonScreen
      label="Loading transaction"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      {/* Back link (PageHeader's backHref row) + eyebrow + title */}
      <div>
        <Skeleton className="h-3 w-40 mb-3" rounded="sm" tone="subtle" />
        <PageHeaderSkeleton titleWidth="w-48" />
      </div>

      {/* Hero — avatar, big amount, merchant name, full date */}
      <div className="flex flex-col items-center text-center gap-2 py-2">
        <SkeletonAvatar size="xl" />
        <Skeleton className="h-9 w-36 mt-2" rounded="sm" />
        <Skeleton className="h-5 w-48" rounded="sm" />
        <Skeleton className="h-4 w-56" rounded="sm" tone="subtle" />
      </div>

      {/* Details card — account / date / synced / status / type rows */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-4 sm:p-6 space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center justify-between">
            <Skeleton className="h-3.5 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-36" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </div>

      {/* Category card — chip, select, source line */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-4 sm:p-6 space-y-3">
        <Skeleton className="h-5 w-28 rounded-full" />
        <Skeleton className="h-10 w-full rounded-xl" tone="subtle" />
        <Skeleton className="h-3 w-44" rounded="sm" tone="subtle" />
      </div>

      {/* Merchant history card — heading + summary + 3 rows */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none divide-y divide-stone-50 dark:divide-white/8 overflow-hidden">
        <div className="p-4 sm:p-6 pb-3">
          <Skeleton className="h-4 w-40" rounded="sm" />
          <Skeleton className="h-3 w-56 mt-1.5" rounded="sm" tone="subtle" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center justify-between px-4 sm:px-6 py-2.5">
            <Skeleton className="h-3.5 w-24" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-16" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </div>

      {/* Receipts card — heading + a row of 3 square tiles */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-4 sm:p-6 space-y-3">
        <Skeleton className="h-4 w-20" rounded="sm" />
        <div className="flex flex-wrap gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-20" rounded="lg" delay={i * STAGGER} />
          ))}
        </div>
      </div>

      {/* Note editor */}
      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-4 sm:p-6 space-y-2">
        <Skeleton className="h-3.5 w-16" rounded="sm" tone="subtle" />
        <Skeleton className="h-10 w-full rounded-xl" tone="subtle" />
      </div>

      {/* One-off toggle + delete button row */}
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-10 w-64 rounded-xl" tone="subtle" />
        <Skeleton className="h-10 w-36 rounded-xl" tone="subtle" />
      </div>
    </SkeletonScreen>
  );
}
