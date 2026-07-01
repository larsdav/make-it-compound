import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /coach/payments: PageHeader with a right-aligned "Bill a client"
 * action, an info banner, an Invoices table (5 rows), then the Services section
 * (table + "Add a service" form card).
 */
export function CoachPaymentsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading payments"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      {/* PageHeader with action */}
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <Skeleton className="h-3 w-16 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
          <Skeleton className="h-7 w-40 mb-2" rounded="lg" />
          <Skeleton className="h-3 w-80" rounded="sm" tone="subtle" />
        </div>
        <Skeleton className="h-10 w-28 rounded-xl shrink-0" tone="subtle" />
      </div>

      {/* Info banner */}
      <Skeleton className="h-14 w-full rounded-xl" tone="subtle" />

      {/* Invoices table (5 rows) */}
      <div>
        <Skeleton className="h-4 w-24 mb-3" rounded="sm" delay={STAGGER} />
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
          <div className="grid grid-cols-5 gap-4 px-5 py-3 bg-stone-50 dark:bg-ink-750 border-b border-stone-100 dark:border-white/8">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-3 w-14" rounded="sm" tone="subtle" delay={STAGGER} />
            ))}
          </div>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="grid grid-cols-5 gap-4 px-5 py-4 border-t border-stone-100 dark:border-white/8">
              <Skeleton className="h-3 w-28" rounded="sm" delay={STAGGER + i * STAGGER} />
              <Skeleton className="h-3 w-16" rounded="sm" tone="subtle" delay={STAGGER + i * STAGGER} />
              <Skeleton className="h-5 w-14 rounded-full" tone="subtle" delay={STAGGER + i * STAGGER} />
              <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={STAGGER + i * STAGGER} />
              <Skeleton className="h-3 w-24 justify-self-end" rounded="sm" tone="subtle" delay={STAGGER + i * STAGGER} />
            </div>
          ))}
        </div>
      </div>

      {/* Services section */}
      <div>
        <Skeleton className="h-4 w-40 mb-3" rounded="sm" delay={STAGGER * 6} />
        <Skeleton className="h-3 w-96 mb-4" rounded="sm" tone="subtle" delay={STAGGER * 6} />
        <SkeletonCard className="p-6">
          <Skeleton className="h-4 w-28 mb-4" rounded="sm" delay={STAGGER * 6} />
          <div className="space-y-3 max-w-lg">
            <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={STAGGER * 6} />
            <Skeleton className="h-16 w-full rounded-xl" tone="subtle" delay={STAGGER * 6} />
            <Skeleton className="h-10 w-40 rounded-xl" tone="subtle" delay={STAGGER * 6} />
          </div>
        </SkeletonCard>
      </div>
    </SkeletonScreen>
  );
}
