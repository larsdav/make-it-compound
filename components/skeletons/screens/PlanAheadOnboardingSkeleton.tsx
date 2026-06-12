import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/onboarding/three-buckets: a single centered setup card —
 * 5-segment step indicator, heading + explainer lines, five checklist-style
 * rows (checkbox, name + sub-line, right-aligned amount) matching the
 * confirm-bills screen anatomy, and a footer total + primary button.
 */
export function PlanAheadOnboardingSkeleton() {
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
        <Skeleton className="h-4 w-3/4 mb-6" rounded="sm" tone="subtle" />

        {/* Checklist rows */}
        <div className="space-y-2 mb-6">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3 px-3 py-2 rounded-xl border border-stone-200 dark:border-white/5">
              <Skeleton className="h-5 w-5" rounded="sm" delay={i * STAGGER} />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-36" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-9 w-28" rounded="lg" delay={i * STAGGER} />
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
