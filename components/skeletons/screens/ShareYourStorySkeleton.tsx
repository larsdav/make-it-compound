import { Skeleton } from "@/components/ui/skeleton";

/** Wireframe of /app/share-your-story: back link, heading + intro, then the
 *  form card (textarea, two inputs, consent line, button). */
export default function ShareYourStorySkeleton() {
  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <Skeleton className="h-4 w-36" />
      <div className="space-y-2">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <div className="rounded-2xl border border-stone-200 dark:border-white/8 p-6 space-y-5">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-11 w-40" />
      </div>
    </div>
  );
}
