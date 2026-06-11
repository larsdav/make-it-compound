import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/bills: header, "coming up" callout, the 7×5 calendar
 * grid card, then two future-month list strips of three bill rows.
 */
export function BillsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading bills"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div className="space-y-2">
        <Skeleton className="h-3 w-20" rounded="sm" />
        <Skeleton className="h-7 w-44" rounded="sm" />
      </div>

      {/* "Coming up" callout */}
      <Skeleton className="h-16 rounded-2xl" tone="subtle" />

      {/* Hero calendar card */}
      <section>
        <div className="flex justify-between mb-3">
          <Skeleton className="h-5 w-32" rounded="sm" />
          <Skeleton className="h-5 w-24" rounded="sm" tone="subtle" />
        </div>
        <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm p-3 sm:p-4">
          <div className="grid grid-cols-7 gap-1 mb-1">
            {Array.from({ length: 7 }, (_, i) => (
              <Skeleton key={i} className="h-4 mx-1.5" rounded="sm" tone="subtle" />
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: 35 }, (_, i) => (
              <Skeleton key={i} className="aspect-square rounded-lg" tone="subtle" />
            ))}
          </div>
        </div>
      </section>

      {/* Future-month strips */}
      {[0, 1].map((m) => (
        <section key={m}>
          <div className="flex justify-between mb-2">
            <Skeleton className="h-4 w-28" rounded="sm" />
            <Skeleton className="h-4 w-20" rounded="sm" tone="subtle" />
          </div>
          <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm divide-y divide-stone-50 dark:divide-dark-300 overflow-hidden">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-2.5">
                <Skeleton className="w-9 h-9 rounded-xl shrink-0" tone="subtle" delay={i * STAGGER} />
                <Skeleton className="w-5 h-5 shrink-0" rounded="full" tone="subtle" delay={i * STAGGER} />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-32" rounded="sm" delay={i * STAGGER} />
                  <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                </div>
                <Skeleton className="h-4 w-14" rounded="sm" delay={i * STAGGER} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </SkeletonScreen>
  );
}
