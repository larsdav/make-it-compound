import { Skeleton, SkeletonAvatar, SkeletonBadge } from "@/components/ui/skeleton";

/**
 * Mirrors a coach client list row: avatar, name + last-active sub-line,
 * status badge. ~68px tall.
 */
export function ClientCardSkeleton({ delay }: { delay?: number }) {
  return (
    <div className="flex items-center gap-4 px-6 py-4" aria-hidden="true">
      <SkeletonAvatar delay={delay} />
      <div className="flex-1 min-w-0 space-y-1.5">
        <Skeleton className="h-4 w-40 max-w-full" rounded="sm" delay={delay} />
        <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={delay} />
      </div>
      <SkeletonBadge className="w-14 shrink-0" delay={delay} />
    </div>
  );
}
