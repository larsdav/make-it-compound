import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /coach/settings: PageHeader, tab strip (Profile / Branding /
 * Billing), then the four profile-tab section cards (photo upload, profile
 * form, coach code, accepting-clients toggle).
 */
export function CoachSettingsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading coach settings"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      {/* PageHeader */}
      <div className="mb-6">
        <Skeleton className="h-3 w-16 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-28" rounded="lg" />
      </div>

      {/* Tab strip (Profile / Branding / Billing) */}
      <div className="flex gap-1 mb-8 border-b border-stone-200 dark:border-white/8">
        {[0, 1, 2].map((i) => (
          <Skeleton
            key={i}
            className="h-9 w-20 rounded-t-lg"
            tone={i === 0 ? undefined : "subtle"}
            delay={i * STAGGER}
          />
        ))}
      </div>

      {/* Profile tab — 4 section cards */}
      <div className="space-y-6">
        {/* Directory Photo */}
        <SkeletonCard className="p-6">
          <Skeleton className="h-4 w-32 mb-1.5" rounded="sm" delay={STAGGER} />
          <Skeleton className="h-3 w-72 mb-4" rounded="sm" tone="subtle" delay={STAGGER} />
          <div className="flex items-center gap-4">
            <Skeleton className="w-16 h-16 rounded-2xl shrink-0" delay={STAGGER} />
            <Skeleton className="h-9 w-32 rounded-lg" tone="subtle" delay={STAGGER} />
          </div>
        </SkeletonCard>

        {/* Profile form */}
        <SkeletonCard className="p-6">
          <Skeleton className="h-4 w-16 mb-1.5" rounded="sm" delay={STAGGER * 2} />
          <Skeleton className="h-3 w-80 mb-4" rounded="sm" tone="subtle" delay={STAGGER * 2} />
          <div className="space-y-3">
            <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={STAGGER * 2} />
            <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={STAGGER * 2} />
            <Skeleton className="h-24 w-full rounded-xl" tone="subtle" delay={STAGGER * 2} />
          </div>
        </SkeletonCard>

        {/* Coach code */}
        <SkeletonCard className="p-6">
          <Skeleton className="h-4 w-32 mb-1.5" rounded="sm" delay={STAGGER * 3} />
          <Skeleton className="h-3 w-64 mb-3" rounded="sm" tone="subtle" delay={STAGGER * 3} />
          <Skeleton className="h-10 w-48 rounded-lg" tone="subtle" delay={STAGGER * 3} />
        </SkeletonCard>

        {/* Accepting clients toggle */}
        <SkeletonCard className="p-6">
          <div className="flex items-center justify-between">
            <div>
              <Skeleton className="h-4 w-40 mb-1.5" rounded="sm" delay={STAGGER * 4} />
              <Skeleton className="h-3 w-64" rounded="sm" tone="subtle" delay={STAGGER * 4} />
            </div>
            <Skeleton className="h-7 w-12 rounded-full" tone="subtle" delay={STAGGER * 4} />
          </div>
        </SkeletonCard>
      </div>
    </SkeletonScreen>
  );
}
