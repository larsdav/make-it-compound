import { Skeleton, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { PageHeaderSkeleton } from "../PageHeaderSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /app/analytics: header + report button, savings-rate reveal
 * card, MethodLensCard (method-shaped pace bars), Sankey block, SpendingCharts
 * (h-72 + h-56 + h-56 + h-40), then the 10-row Top Merchants card.
 */
export function AnalyticsSkeleton() {
  return (
    <SkeletonScreen
      label="Loading analytics"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <PageHeaderSkeleton titleWidth="w-40" action />

      {/* RealSavingsRateCard — large reveal card with rate + breakdown */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-3 w-28 mb-3" rounded="sm" tone="subtle" />
        <Skeleton className="h-12 w-36 mb-4" rounded="sm" />
        <div className="flex gap-3">
          <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={STAGGER} />
          <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={STAGGER * 2} />
          <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={STAGGER * 3} />
        </div>
      </SkeletonCard>

      {/* MethodLensCard — current-month spending in the user's budget method's
          own terms (title + description + 2-3 labeled pace bars). Renders
          nothing for zero-based/custom/no-setup on the real page, but the
          skeleton always shows the block since we don't know the method yet. */}
      <SkeletonCard className="p-6">
        <Skeleton className="h-4 w-64 mb-1.5" rounded="sm" />
        <Skeleton className="h-3 w-72 mb-4" rounded="sm" tone="subtle" />
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i}>
              <div className="flex items-center justify-between mb-1">
                <Skeleton className="h-3.5 w-24" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-3 w-32" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-2 w-full rounded-full" tone="subtle" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </SkeletonCard>

      {/* CashflowSankey */}
      <Skeleton className="h-48 rounded-2xl" tone="subtle" />

      {/* SpendingCharts — category breakdown, trend, avg categories, savings rate */}
      <Skeleton className="h-72 rounded-2xl" tone="subtle" />
      <Skeleton className="h-56 rounded-2xl" tone="subtle" />
      <Skeleton className="h-56 rounded-2xl" tone="subtle" delay={STAGGER} />
      <Skeleton className="h-40 rounded-2xl" tone="subtle" delay={STAGGER * 2} />

      {/* Top Merchants card — header + 10 merchant rows */}
      <SkeletonCard className="p-5 sm:p-6">
        <div className="flex items-start justify-between mb-4">
          <div>
            <Skeleton className="h-3 w-24 mb-1.5" rounded="sm" tone="subtle" />
            <Skeleton className="h-4 w-32" rounded="sm" />
          </div>
          <Skeleton className="h-7 w-36 rounded-xl" tone="subtle" />
        </div>
        <Skeleton className="h-3 w-40 mb-3" rounded="sm" tone="subtle" />
        <div className="space-y-3">
          {Array.from({ length: 10 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 py-1">
              <Skeleton className="w-7 h-7 rounded-full shrink-0" delay={i * STAGGER} />
              <div className="flex-1 min-w-0">
                <div className="flex justify-between mb-1.5">
                  <Skeleton className="h-3.5 w-28" rounded="sm" delay={i * STAGGER} />
                  <Skeleton className="h-3.5 w-14" rounded="sm" delay={i * STAGGER} />
                </div>
                <Skeleton className="h-1 w-full rounded-full" tone="subtle" delay={i * STAGGER} />
              </div>
            </div>
          ))}
        </div>
      </SkeletonCard>
    </SkeletonScreen>
  );
}
