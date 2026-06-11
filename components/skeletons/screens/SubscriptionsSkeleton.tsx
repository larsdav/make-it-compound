import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/subscriptions: PageHeader, then five recurring-merchant
 * rows (name + cadence sub-line, monthly amount) at the real h-20 height.
 */
export function SubscriptionsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading subscriptions"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-44" />
      <div className="space-y-3">
        {Array.from({ length: 5 }, (_, i) => (
          <SkeletonCard key={i} className="h-20 px-5 py-4 flex items-center justify-between">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-40" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
            <Skeleton className="h-4 w-16" rounded="sm" delay={i * STAGGER} />
          </SkeletonCard>
        ))}
      </div>
    </SkeletonScreen>
  );
}
