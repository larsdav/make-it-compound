import { Skeleton } from "@/components/ui/skeleton";

/** Wireframe of /app/wrapped: gradient hero block, 2-col stat tiles, share card. */
export default function WrappedSkeleton() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 py-8 space-y-6">
      <Skeleton className="h-44 w-full" rounded="lg" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-2xl border border-stone-200 dark:border-white/8 p-6 space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-stone-200 dark:border-white/8 p-6 space-y-3">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-56 w-full" rounded="lg" />
        <Skeleton className="h-11 w-44" />
      </div>
    </div>
  );
}
