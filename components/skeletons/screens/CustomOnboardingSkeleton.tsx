import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/onboarding/custom: a single centered setup card —
 * 5-segment step indicator, heading + explainer lines, four bucket
 * allocation rows (color dot + name + target input) matching the allocations
 * screen anatomy, and a footer running-total + primary button.
 */
export function CustomOnboardingSkeleton() {
  return (
    <SkeletonScreen
      label="Loading budget setup"
      className="min-h-screen flex items-start justify-center px-4 py-12"
    >
      <div className="w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8">
        {/* Step indicator */}
        <div className="flex items-center gap-1.5 mb-8">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-1.5 flex-1" rounded="full" tone="subtle" delay={i * STAGGER} />
          ))}
        </div>

        {/* Heading + explainer */}
        <Skeleton className="h-7 w-64 mb-3" rounded="sm" />
        <Skeleton className="h-4 w-full mb-1.5" rounded="sm" tone="subtle" />
        <Skeleton className="h-4 w-2/3 mb-6" rounded="sm" tone="subtle" />

        {/* Bucket allocation rows */}
        <div className="space-y-4 mb-6">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-xl border border-stone-200 dark:border-white/5 p-4">
              <div className="flex items-center gap-2 mb-2">
                <Skeleton className="h-3 w-3 rounded-full" delay={i * STAGGER} />
                <Skeleton className="h-5 w-32" rounded="sm" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-3 w-3/4 mb-3" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>

        {/* Footer: running total + primary button */}
        <div className="flex items-center justify-between">
          <Skeleton className="h-4 w-40" rounded="sm" tone="subtle" />
          <Skeleton className="h-11 w-40" rounded="lg" />
        </div>
      </div>
    </SkeletonScreen>
  );
}
