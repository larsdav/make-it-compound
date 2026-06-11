import { Skeleton } from "@/components/ui/skeleton";

/**
 * Mirrors PageHeader (eyebrow + h1, optional right-side action slot).
 * Matches the real header's mb-6 rhythm so the content below doesn't shift.
 */
export function PageHeaderSkeleton({
  titleWidth = "w-40",
  action = false,
}: {
  titleWidth?: string;
  action?: boolean;
}) {
  return (
    <div className="mb-6 flex items-start justify-between gap-4" aria-hidden="true">
      <div>
        <Skeleton
          className="h-3 w-16 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className={`h-7 ${titleWidth}`} rounded="lg" />
      </div>
      {action && <Skeleton className="h-9 w-36 shrink-0" rounded="lg" />}
    </div>
  );
}
