import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /coach/invite: PageHeader with description (slot usage), coach
 * code card, "Invite One Client" section card, "Invite Your Whole Book" section
 * card, then a Pending Invitations table with 3 rows.
 */
export function CoachInviteSkeleton() {
  return (
    <SkeletonScreen
      label="Loading invites"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      {/* PageHeader with description line */}
      <div className="mb-6">
        <Skeleton className="h-3 w-16 mb-1.5 bg-amber-200/60 dark:bg-amber-800/30" rounded="sm" tone="none" />
        <Skeleton className="h-7 w-40 mb-2" rounded="lg" />
        <Skeleton className="h-3 w-72" rounded="sm" tone="subtle" />
      </div>

      {/* Coach code card */}
      <SkeletonCard className="p-5">
        <div className="flex items-center justify-between">
          <div>
            <Skeleton className="h-4 w-28 mb-1.5" rounded="sm" delay={STAGGER} />
            <Skeleton className="h-3 w-56" rounded="sm" tone="subtle" delay={STAGGER} />
          </div>
          <Skeleton className="h-9 w-24 rounded-lg" tone="subtle" delay={STAGGER} />
        </div>
      </SkeletonCard>

      {/* Invite One Client section */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-4 w-32 mb-4" rounded="sm" delay={STAGGER * 2} />
        <div className="space-y-3">
          <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={STAGGER * 2} />
          <Skeleton className="h-10 w-32 rounded-xl" tone="subtle" delay={STAGGER * 2} />
        </div>
      </SkeletonCard>

      {/* Bulk invite section */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-4 w-48 mb-1.5" rounded="sm" delay={STAGGER * 3} />
        <Skeleton className="h-3 w-80 mb-4" rounded="sm" tone="subtle" delay={STAGGER * 3} />
        <Skeleton className="h-24 w-full rounded-xl" tone="subtle" delay={STAGGER * 3} />
        <div className="flex gap-2 mt-3">
          <Skeleton className="h-10 w-32 rounded-xl" tone="subtle" delay={STAGGER * 3} />
          <Skeleton className="h-10 w-28 rounded-xl" tone="subtle" delay={STAGGER * 3} />
        </div>
      </SkeletonCard>

      {/* Pending Invitations table */}
      <div>
        <Skeleton className="h-4 w-40 mb-3" rounded="sm" delay={STAGGER * 4} />
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
          <div className="grid grid-cols-4 gap-4 px-6 py-3 bg-stone-50 dark:bg-ink-750 border-b border-stone-100 dark:border-white/8">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-3 w-14" rounded="sm" tone="subtle" delay={STAGGER * 4} />
            ))}
          </div>
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid grid-cols-4 gap-4 px-6 py-4 border-t border-stone-100 dark:border-white/8">
              <Skeleton className="h-3 w-36" rounded="sm" delay={(STAGGER * 4) + i * STAGGER} />
              <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={(STAGGER * 4) + i * STAGGER} />
              <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={(STAGGER * 4) + i * STAGGER} />
              <Skeleton className="h-7 w-20 rounded-lg" tone="subtle" delay={(STAGGER * 4) + i * STAGGER} />
            </div>
          ))}
        </div>
      </div>
    </SkeletonScreen>
  );
}
