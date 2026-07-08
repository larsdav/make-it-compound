import { Skeleton } from "@/components/ui/skeleton";

/** Wireframe of /app/settings/refer: heading + blurb, link card, 3 stat tiles. */
export default function ReferSkeleton() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-7 w-44" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <div className="rounded-2xl border border-stone-200 dark:border-white/8 p-6 space-y-4">
        <Skeleton className="h-3 w-20" />
        <div className="flex gap-3">
          <Skeleton className="h-11 flex-1" />
          <Skeleton className="h-11 w-28" />
        </div>
        <Skeleton className="h-4 w-5/6" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-2xl border border-stone-200 dark:border-white/8 p-5 space-y-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-8 w-12" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}
