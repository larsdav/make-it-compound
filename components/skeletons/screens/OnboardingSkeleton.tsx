import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

/**
 * Wireframe of /app/onboarding: step eyebrow, large title, two body lines,
 * content card, primary CTA (emerald-tinted like the real button).
 */
export function OnboardingSkeleton() {
  return (
    <SkeletonScreen label="Loading onboarding" className="max-w-2xl mx-auto px-4 sm:px-6 py-12">
      <Skeleton className="h-3 w-20 mb-3" rounded="sm" />
      <Skeleton className="h-9 w-72 mb-6" rounded="sm" />
      <Skeleton className="h-4 w-full mb-2" rounded="sm" tone="subtle" />
      <Skeleton className="h-4 w-5/6 mb-8" rounded="sm" tone="subtle" />
      <Skeleton className="h-32 rounded-2xl mb-4" tone="subtle" />
      <Skeleton
        className="h-12 w-40 rounded-xl bg-emerald-200 dark:bg-emerald-900/40"
        tone="none"
      />
    </SkeletonScreen>
  );
}
