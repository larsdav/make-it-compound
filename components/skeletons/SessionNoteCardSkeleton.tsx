import { Skeleton, SkeletonBadge, SkeletonCard, SkeletonText } from "@/components/ui/skeleton";

/**
 * Mirrors a session note card: date + type badge header line, two preview
 * lines (second ~60%), client/coach label. ~104px tall.
 */
export function SessionNoteCardSkeleton({ delay }: { delay?: number }) {
  return (
    <SkeletonCard>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Skeleton className="h-3.5 w-20" rounded="sm" delay={delay} />
          <SkeletonBadge delay={delay} />
        </div>
        <Skeleton className="h-3 w-14" rounded="sm" tone="subtle" delay={delay} />
      </div>
      <SkeletonText className="w-full mb-2" tone="subtle" delay={delay} />
      <SkeletonText className="w-3/5 mb-3" tone="subtle" delay={delay} />
      <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={delay} />
    </SkeletonCard>
  );
}
