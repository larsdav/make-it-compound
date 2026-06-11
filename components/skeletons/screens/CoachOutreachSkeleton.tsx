import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/** Wireframe of /coach/outreach: PageHeader + three step cards. */
export function CoachOutreachSkeleton() {
  return (
    <SkeletonScreen
      label="Loading outreach"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-36" />
      {[0, 1, 2].map((i) => (
        <SkeletonCard key={i} className="p-5">
          <Skeleton className="h-4 w-32 mb-3" rounded="sm" delay={i * STAGGER} />
          <Skeleton className="h-16 w-full" tone="subtle" delay={i * STAGGER} />
        </SkeletonCard>
      ))}
    </SkeletonScreen>
  );
}
