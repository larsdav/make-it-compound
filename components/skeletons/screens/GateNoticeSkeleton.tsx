import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

/**
 * Wireframe for the narrow notice/gate pages (household-coverage-ended,
 * legal re-accept, coach onboarding): heading, body lines, content card,
 * primary CTA.
 */
export function GateNoticeSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <SkeletonScreen label={label} className="max-w-2xl mx-auto px-4 sm:px-6 py-12">
      <Skeleton className="h-8 w-72 mb-4" rounded="sm" />
      <Skeleton className="h-4 w-full mb-2" rounded="sm" tone="subtle" />
      <Skeleton className="h-4 w-5/6 mb-8" rounded="sm" tone="subtle" />
      <Skeleton className="h-40 rounded-2xl mb-6" tone="subtle" />
      <Skeleton className="h-12 w-48 rounded-xl bg-brand-green/20" tone="none" />
    </SkeletonScreen>
  );
}
