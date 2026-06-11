import { Skeleton, SkeletonBadge, SkeletonText } from "@/components/ui/skeleton";

/**
 * Mirrors the transaction list row (merchant icon, name + category/date
 * sub-line, amount). ~64px tall — same as the real row at px-5/6 py-3.5.
 */
export function TransactionRowSkeleton({
  delay,
  className = "px-5",
}: {
  delay?: number;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-4 py-3.5 ${className}`} aria-hidden="true">
      <Skeleton className="w-9 h-9 rounded-xl shrink-0" delay={delay} />
      <div className="flex-1 min-w-0 space-y-1.5">
        <Skeleton className="h-3.5 w-40 max-w-full" rounded="sm" delay={delay} />
        <div className="flex items-center gap-2">
          <SkeletonBadge tone="subtle" delay={delay} />
          <Skeleton className="h-3 w-14" rounded="sm" tone="subtle" delay={delay} />
        </div>
      </div>
      <SkeletonText className="w-16 shrink-0" delay={delay} />
    </div>
  );
}
