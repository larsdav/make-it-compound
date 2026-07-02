import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/goals: PageHeader, then the optional MethodGoalCard
 * tie-in (pay-yourself-first's built-in-first-goal callout or plan-ahead's
 * sinking-funds cross-link — a short tinted card), a "Savings Goals" section
 * with a 2-col grid of goal cards, then a "Debts" section with a list card
 * of debt rows (name + APR, progress bar, balance).
 */
export function GoalsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading goals"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-36" />

      {/* MethodGoalCard — method tie-in callout (renders for pay-yourself-first
          / plan-ahead only on the real page; skeleton always shows the slot). */}
      <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-800 p-5">
        <Skeleton className="h-3 w-40 mb-2" rounded="sm" tone="subtle" />
        <Skeleton className="h-3.5 w-full mb-1.5" rounded="sm" />
        <Skeleton className="h-3.5 w-2/3" rounded="sm" />
      </div>

      {/* Savings Goals section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <Skeleton className="h-5 w-32" rounded="sm" />
          <Skeleton className="h-4 w-16" rounded="sm" tone="subtle" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <SkeletonCard key={i} className="p-6">
              <div className="flex items-center gap-2.5 mb-3">
                <Skeleton className="w-7 h-7 rounded-lg shrink-0" delay={i * STAGGER} />
                <Skeleton className="h-4 w-32" rounded="sm" delay={i * STAGGER} />
              </div>
              <SkeletonProgressBar tone="subtle" delay={i * STAGGER} />
              <div className="flex justify-between mt-3">
                <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
            </SkeletonCard>
          ))}
        </div>
      </div>

      {/* Debts section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <Skeleton className="h-5 w-16 mb-1" rounded="sm" />
            <Skeleton className="h-3 w-48" rounded="sm" tone="subtle" />
          </div>
          <Skeleton className="h-4 w-16" rounded="sm" tone="subtle" />
        </div>
        <SkeletonCard className="divide-y divide-stone-100 dark:divide-white/8 overflow-hidden">
          {[0, 1, 2].map((i) => (
            <div key={i} className="px-6 py-5">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <Skeleton className="h-4 w-36 mb-1.5" rounded="sm" delay={i * STAGGER} />
                  <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
                </div>
                <Skeleton className="h-5 w-20" rounded="sm" delay={i * STAGGER} />
              </div>
              <SkeletonProgressBar tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </SkeletonCard>
      </div>
    </SkeletonScreen>
  );
}
