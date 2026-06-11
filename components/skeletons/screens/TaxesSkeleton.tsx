import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/taxes: header + year picker, inputs panel, standard-vs-
 * itemized card, Schedule A section (heading + three cards), editor strip.
 */
export function TaxesSkeleton() {
  return (
    <SkeletonScreen
      label="Loading tax summary"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Skeleton className="h-3 w-20 mb-2" rounded="sm" />
          <Skeleton className="h-7 w-64" rounded="sm" />
          <Skeleton className="h-3 w-80 mt-2" rounded="sm" tone="subtle" />
        </div>
        <Skeleton className="h-9 w-28 shrink-0" rounded="sm" />
      </div>
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-16" />
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-44" />
      <div className="space-y-3">
        <Skeleton className="h-5 w-56" rounded="sm" />
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-20 px-5 py-4 flex items-center justify-between"
          >
            <Skeleton className="h-4 w-44" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-4 w-20" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </div>
      <div className="bg-white dark:bg-dark-700 rounded-2xl border border-stone-200/70 dark:border-dark-300 shadow-sm h-16" />
    </SkeletonScreen>
  );
}
