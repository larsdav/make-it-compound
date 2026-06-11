import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/goals: PageHeader, then a 2-col grid of four goal cards
 * (emoji + title line, progress bar, saved/target amounts).
 */
export function GoalsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading goals"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-36" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonCard key={i} className="p-5 h-32">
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
    </SkeletonScreen>
  );
}
