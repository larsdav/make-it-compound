import { Skeleton } from "@/components/ui/skeleton";

/**
 * Mirrors an account row inside an institution group card (px-6 py-4):
 * name + mask sub-line, type badge (sm+), balance column. ~72px tall.
 */
export function AccountCardSkeleton({ delay }: { delay?: number }) {
  return (
    <div className="flex items-center gap-4 px-6 py-4" aria-hidden="true">
      <div className="flex-1 min-w-0 space-y-1.5">
        <Skeleton className="h-3.5 w-36 max-w-full" rounded="sm" delay={delay} />
        <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={delay} />
      </div>
      <Skeleton className="hidden sm:block w-[72px] h-[22px]" tone="subtle" delay={delay} />
      <div className="text-right space-y-1.5 shrink-0">
        <Skeleton className="h-4 w-20" rounded="sm" delay={delay} />
        <Skeleton className="h-2.5 w-16 ml-auto" rounded="sm" tone="subtle" delay={delay} />
      </div>
    </div>
  );
}
