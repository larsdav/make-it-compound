import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /admin (app/(admin)/admin/page.tsx): eyebrow + h1, a 4-col
 * KPI grid, a second 4-col sub-stat/quick-link row, then the stacked Card
 * sections (activation funnel, trial conversion, Plaid cost, merchant
 * enrichment, unit economics, Compound for Coaches), and the recent-signups
 * table.
 */
export function AdminOverviewSkeleton() {
  return (
    <SkeletonScreen
      label="Loading admin overview"
      className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14"
    >
      <header className="mb-10">
        <Skeleton
          className="h-3 w-14 mb-2 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className="h-8 w-64" rounded="lg" />
      </header>

      {/* KPI grid with 30-day deltas */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonCard key={i} className="p-5">
            <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-7 w-16 mb-2" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
          </SkeletonCard>
        ))}
      </div>

      {/* Sub-stats + quick link to subscriptions */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-10">
        {[0, 1, 2].map((i) => (
          <SkeletonCard key={i} className="p-5">
            <Skeleton className="h-3 w-16 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-7 w-12" rounded="sm" delay={i * STAGGER} />
          </SkeletonCard>
        ))}
        <Skeleton className="rounded-2xl" tone="subtle" />
      </div>

      {/* Activation funnel */}
      <SkeletonCard className="p-6 mb-6">
        <Skeleton className="h-4 w-32 mb-5" rounded="sm" />
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}>
              <div className="flex items-baseline justify-between mb-1">
                <Skeleton className="h-3 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
                <Skeleton className="h-3 w-16" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-2.5 w-full rounded-full" tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Trial conversion */}
      <SkeletonCard className="p-6 mb-6">
        <Skeleton className="h-4 w-48 mb-4" rounded="sm" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}>
              <Skeleton className="h-3 w-16 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-6 w-12" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Plaid cost */}
      <SkeletonCard className="p-6 mb-6">
        <div className="flex items-baseline justify-between mb-4">
          <Skeleton className="h-4 w-24" rounded="sm" />
          <Skeleton className="h-3 w-56" rounded="sm" tone="subtle" />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i}>
              <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-6 w-14" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Merchant enrichment cache */}
      <SkeletonCard className="p-6 mb-6">
        <div className="flex items-baseline justify-between mb-4">
          <Skeleton className="h-4 w-56" rounded="sm" />
          <Skeleton className="h-3 w-64" rounded="sm" tone="subtle" />
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}>
              <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-6 w-14" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Unit economics & infra */}
      <SkeletonCard className="p-6 mb-6">
        <Skeleton className="h-4 w-44 mb-4" rounded="sm" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}>
              <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-6 w-14" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Compound for Coaches — stat row + distribution histogram */}
      <SkeletonCard className="p-6 mb-6">
        <Skeleton className="h-4 w-44 mb-4" rounded="sm" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}>
              <Skeleton className="h-3 w-20 mb-2" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-6 w-14" rounded="sm" delay={i * STAGGER} />
            </div>
          ))}
        </div>
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-3 w-8" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-4 flex-1 rounded" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-3 w-5" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* Quick links row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-10">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 rounded-2xl" tone="subtle" delay={i * STAGGER} />
        ))}
      </div>

      {/* Recent signups table */}
      <Skeleton className="h-4 w-32 mb-3" rounded="sm" />
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="h-10 border-b border-stone-100 dark:border-white/8" />
        {Array.from({ length: 5 }, (_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 px-6 py-3 border-t border-stone-100 dark:border-white/8"
          >
            <Skeleton className="h-3.5 flex-1" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-3.5 flex-1" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-20" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-16" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-4 w-14 rounded-full" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>
    </SkeletonScreen>
  );
}
