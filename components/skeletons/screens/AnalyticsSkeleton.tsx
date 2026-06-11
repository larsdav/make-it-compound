import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/analytics: header + report button, 3 stat cards, the
 * two chart blocks at the real chart heights (h-72 + h-56).
 */
export function AnalyticsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading analytics"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-40" action />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <StatCardSkeleton key={i} delay={i * STAGGER} />
        ))}
      </div>
      <Skeleton className="h-72 rounded-2xl" tone="subtle" />
      <Skeleton className="h-56 rounded-2xl" tone="subtle" />
    </SkeletonScreen>
  );
}
