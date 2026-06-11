import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";

/**
 * Mirrors a dashboard metric card (p-5): small label, large value, optional
 * trend line. ~100px tall; fills its grid cell.
 */
export function StatCardSkeleton({
  trend = false,
  delay,
}: {
  /** Render the third (trend/sub-label) line — dashboards vary. */
  trend?: boolean;
  delay?: number;
}) {
  return (
    <SkeletonCard className="p-5">
      <Skeleton className="h-3 w-20 mb-3" rounded="sm" tone="subtle" delay={delay} />
      <Skeleton className="h-7 w-28" rounded="sm" delay={delay} />
      {trend && <Skeleton className="h-3 w-24 mt-2" rounded="sm" tone="subtle" delay={delay} />}
    </SkeletonCard>
  );
}
