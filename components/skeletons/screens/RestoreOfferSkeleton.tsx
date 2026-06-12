import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

/**
 * Wireframe of /app/onboarding/[method]/restore-offer: a single centered
 * card — "Welcome back" headline, explainer line, the previous-setup summary
 * block (last-used line + stats line), and the two action buttons.
 */
export function RestoreOfferSkeleton() {
  return (
    <SkeletonScreen
      label="Loading your previous setup"
      className="min-h-screen flex items-start justify-center px-4 py-12"
    >
      <div className="w-full max-w-xl bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-8">
        <Skeleton className="h-7 w-64 mb-3" rounded="sm" />
        <Skeleton className="h-4 w-full mb-1.5" rounded="sm" tone="subtle" />
        <Skeleton className="h-4 w-4/5 mb-6" rounded="sm" tone="subtle" />
        <div className="rounded-xl border border-stone-200/70 dark:border-white/8 p-5 mb-6">
          <Skeleton className="h-3 w-32 mb-3" rounded="sm" tone="subtle" />
          <Skeleton className="h-5 w-3/4 mb-2" rounded="sm" delay={80} />
          <Skeleton className="h-4 w-1/2" rounded="sm" tone="subtle" delay={160} />
        </div>
        <div className="flex flex-wrap gap-3">
          <Skeleton className="h-11 w-52" rounded="lg" delay={240} />
          <Skeleton className="h-11 w-32" rounded="lg" delay={320} />
        </div>
      </div>
    </SkeletonScreen>
  );
}
