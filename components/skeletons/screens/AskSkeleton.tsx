import { Skeleton, SkeletonCard, SkeletonText } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/ask: header lines, the suggestions card (intro line +
 * 4 suggestion rows), input bar with Ask button, disclaimer line.
 */
export function AskSkeleton() {
  return (
    <SkeletonScreen
      label="Loading Ask Compound"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div>
        <Skeleton className="h-3 w-16 mb-2" rounded="sm" />
        <Skeleton className="h-7 w-48" rounded="sm" />
        <Skeleton className="h-3 w-96 mt-2" rounded="sm" tone="subtle" />
      </div>
      <SkeletonCard className="p-5">
        <SkeletonText className="w-3/4 mb-3" tone="subtle" />
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10 w-full" rounded="lg" delay={i * STAGGER} />
          ))}
        </div>
      </SkeletonCard>
      <div className="flex items-center gap-2">
        <Skeleton className="h-10 flex-1" rounded="lg" />
        <Skeleton className="h-10 w-16" rounded="lg" />
      </div>
      <Skeleton className="h-3 w-72" rounded="sm" tone="subtle" />
    </SkeletonScreen>
  );
}
