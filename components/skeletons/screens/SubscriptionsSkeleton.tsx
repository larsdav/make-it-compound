import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/subscriptions: PageHeader, 3-stat grid (count / monthly /
 * annual totals), then a single divided list card of six recurring-merchant
 * rows — icon tile, name + cadence sub-line, right-aligned monthly amount +
 * per-charge sub-line — matching the real row anatomy so content fills in
 * without reflow. The attention cards (creep / price hikes / possibly
 * cancelled) are conditional and dismissable, so they're not wireframed.
 */
export function SubscriptionsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading subscriptions"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-44" />

      {/* 3-stat summary: Subscriptions Found / Est. Monthly Total / Est. Annual Total */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm px-5 py-4"
          >
            <Skeleton className="h-3 w-24 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-5 w-16" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </div>

      {/* Subscription list: one card, divided rows */}
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="divide-y divide-stone-100 dark:divide-white/8">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="px-3 sm:px-5 py-3 flex items-center gap-3">
              <Skeleton className="w-9 h-9 shrink-0" rounded="lg" delay={i * STAGGER} />
              <div className="flex-1 min-w-0 space-y-1.5">
                <Skeleton className="h-4 w-40" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <div className="flex flex-col items-end space-y-1.5">
                <Skeleton className="h-4 w-16" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-12" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
            </div>
          ))}
        </div>
      </SkeletonCard>
    </SkeletonScreen>
  );
}
