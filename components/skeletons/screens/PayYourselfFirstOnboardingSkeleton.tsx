import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/onboarding/pay-yourself-first: a single centered setup
 * card — 4-segment step indicator, heading + explainer lines, segmented
 * control, slider block, and the prominent "available to spend" panel
 * matching the savings-target screen anatomy, plus the footer button.
 */
export function PayYourselfFirstOnboardingSkeleton() {
  return (
    <SkeletonScreen
      label="Loading budget setup"
      className="min-h-screen flex items-start justify-center px-4 py-12"
    >
      <div className="w-full max-w-2xl bg-white dark:bg-ink-800 rounded-2xl shadow-sm border border-stone-200/70 dark:border-white/8 p-6 sm:p-8">
        {/* Step indicator */}
        <div className="flex items-center gap-1.5 mb-8">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-1.5 flex-1" rounded="full" tone="subtle" delay={i * STAGGER} />
          ))}
        </div>

        {/* Heading + explainer */}
        <Skeleton className="h-7 w-56 mb-3" rounded="sm" />
        <Skeleton className="h-4 w-full mb-1.5" rounded="sm" tone="subtle" />
        <Skeleton className="h-4 w-3/4 mb-6" rounded="sm" tone="subtle" />

        {/* Segmented control */}
        <Skeleton className="h-11 w-56 mb-6" rounded="lg" tone="subtle" />

        {/* Slider block */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-2">
            <Skeleton className="h-4 w-44" rounded="sm" />
            <Skeleton className="h-4 w-20" rounded="sm" />
          </div>
          <Skeleton className="h-2 w-full" rounded="full" />
        </div>

        {/* Available-to-spend panel */}
        <div className="rounded-xl bg-off-white dark:bg-ink-750 p-5 mb-6">
          <div className="flex items-center justify-between mb-3">
            <Skeleton className="h-4 w-24" rounded="sm" tone="subtle" />
            <Skeleton className="h-5 w-28" rounded="sm" />
          </div>
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-32" rounded="sm" tone="subtle" />
            <Skeleton className="h-9 w-40" rounded="sm" />
          </div>
        </div>

        {/* Footer button */}
        <div className="flex justify-end">
          <Skeleton className="h-11 w-40" rounded="lg" />
        </div>
      </div>
    </SkeletonScreen>
  );
}
