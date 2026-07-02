import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Shared wireframe for the admin detail drill-ins (/admin/clients/[id],
 * /admin/coaches/[coachId]): back link, header block (name + meta line), a
 * 4-col stat grid, and a couple of section cards below.
 */
export function AdminDetailSkeleton() {
  return (
    <SkeletonScreen
      label="Loading detail"
      className="max-w-5xl mx-auto px-6 lg:px-10 py-10"
    >
      <Skeleton className="h-3 w-24 mb-6" rounded="sm" tone="subtle" />

      <header className="mb-10">
        <Skeleton
          className="h-3 w-24 mb-2 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className="h-8 w-64 mb-2" rounded="lg" />
        <Skeleton className="h-3 w-56" rounded="sm" tone="subtle" />
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonCard key={i} className="p-5">
            <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-6 w-16" rounded="sm" delay={i * STAGGER} />
          </SkeletonCard>
        ))}
      </div>

      {[0, 1].map((i) => (
        <SkeletonCard key={i} className="p-6 mb-8">
          <Skeleton className="h-4 w-40 mb-4" rounded="sm" delay={i * STAGGER} />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((j) => (
              <div key={j}>
                <Skeleton className="h-2.5 w-20 mb-1.5" rounded="sm" tone="subtle" delay={(i + j) * STAGGER} />
                <Skeleton className="h-3.5 w-24" rounded="sm" delay={(i + j) * STAGGER} />
              </div>
            ))}
          </div>
        </SkeletonCard>
      ))}

      {/* Connected clients / related list */}
      <Skeleton className="h-4 w-40 mb-3" rounded="sm" />
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="h-10 border-b border-stone-100 dark:border-white/8" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-4 px-6 py-3.5 border-t border-stone-100 dark:border-white/8">
            <Skeleton className="h-3.5 flex-1" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-16" rounded="sm" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>
    </SkeletonScreen>
  );
}
