import { Skeleton, SkeletonAvatar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

/**
 * Wireframe of /c/[slug] (public coach landing): avatar + name header,
 * three bio lines, CTA button (brand-green tint like the real button).
 */
export function CoachLandingSkeleton() {
  return (
    <SkeletonScreen label="Loading coach profile" className="max-w-3xl mx-auto px-6 py-16">
      <div className="flex items-center gap-5 mb-8">
        <SkeletonAvatar size="xl" />
        <div className="flex-1">
          <Skeleton className="h-7 w-56 mb-3" rounded="sm" />
          <Skeleton className="h-3 w-32" rounded="sm" tone="subtle" />
        </div>
      </div>
      <Skeleton className="h-4 w-full mb-2" rounded="sm" tone="subtle" />
      <Skeleton className="h-4 w-5/6 mb-2" rounded="sm" tone="subtle" />
      <Skeleton className="h-4 w-4/6 mb-8" rounded="sm" tone="subtle" />
      <Skeleton className="h-12 w-48 rounded-xl bg-brand-green/20" tone="none" />
    </SkeletonScreen>
  );
}
