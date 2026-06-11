import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/reports: header with description line, then three
 * report cards (month label, headline, three metric chips, health ring).
 */
export function ReportsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading reports"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      <div className="mb-6">
        <Skeleton className="h-3 w-20 mb-2" rounded="sm" />
        <Skeleton className="h-7 w-44 mb-2" rounded="sm" />
        <Skeleton className="h-4 w-72" rounded="sm" tone="subtle" />
      </div>
      <ul className="space-y-3">
        {[0, 1, 2].map((i) => (
          <li key={i}>
            <SkeletonCard className="p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <Skeleton className="h-3 w-24 mb-2" rounded="sm" delay={i * STAGGER} />
                  <Skeleton className="h-4 w-3/4 mb-3" rounded="sm" delay={i * STAGGER} />
                  <div className="flex gap-4">
                    <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                    <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                    <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                  </div>
                </div>
                <Skeleton className="w-12 h-12" rounded="full" delay={i * STAGGER} />
              </div>
            </SkeletonCard>
          </li>
        ))}
      </ul>
    </SkeletonScreen>
  );
}
