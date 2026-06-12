import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /coach/settings/methodology/custom: PageHeader + back link,
 * the metadata panel (name input, description textarea, active toggle, save
 * row) beside the bucket-builder column (3 bucket cards + add button).
 */
export function CustomTemplateBuilderSkeleton() {
  return (
    <SkeletonScreen
      label="Loading custom method builder"
      className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      {/* PageHeader + back link */}
      <div className="mb-6">
        <Skeleton className="h-3 w-24 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-44" rounded="lg" />
      </div>
      <Skeleton className="h-4 w-28 mb-8" rounded="sm" tone="subtle" />

      <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-6 items-start">
        {/* Metadata panel */}
        <SkeletonCard className="p-6">
          <Skeleton className="h-3 w-32 mb-1.5" rounded="sm" tone="subtle" />
          <Skeleton className="h-10 w-full mb-5 rounded-xl" />
          <Skeleton className="h-3 w-56 mb-1.5" rounded="sm" tone="subtle" delay={STAGGER} />
          <Skeleton className="h-32 w-full mb-5 rounded-xl" delay={STAGGER} />
          <div className="flex items-center justify-between mb-5">
            <Skeleton className="h-4 w-20" rounded="sm" delay={STAGGER * 2} />
            <Skeleton className="h-7 w-12 rounded-full" tone="subtle" delay={STAGGER * 2} />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-11 w-36 rounded-xl" delay={STAGGER * 3} />
            <Skeleton className="h-11 w-40 rounded-xl" tone="subtle" delay={STAGGER * 3} />
          </div>
        </SkeletonCard>

        {/* Bucket cards */}
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <SkeletonCard key={i} className="p-5">
              <div className="flex items-center gap-2 mb-3">
                <Skeleton className="h-3 w-3 rounded-full" delay={i * STAGGER} />
                <Skeleton className="h-9 flex-1 rounded-xl" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-9 w-full mb-3 rounded-xl" tone="subtle" delay={i * STAGGER} />
              <div className="grid sm:grid-cols-2 gap-3 mb-3">
                <Skeleton className="h-9 w-full rounded-xl" tone="subtle" delay={i * STAGGER} />
                <Skeleton className="h-9 w-full rounded-xl" tone="subtle" delay={i * STAGGER} />
              </div>
              <div className="flex gap-2">
                {[0, 1, 2].map((j) => (
                  <Skeleton key={j} className="h-7 w-7 rounded-full" tone="subtle" delay={i * STAGGER} />
                ))}
              </div>
            </SkeletonCard>
          ))}
          <Skeleton className="h-11 w-full rounded-xl" tone="subtle" delay={STAGGER * 4} />
        </div>
      </div>
    </SkeletonScreen>
  );
}
