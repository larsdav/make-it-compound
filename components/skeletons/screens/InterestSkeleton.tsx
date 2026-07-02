import { Skeleton, SkeletonCard, SkeletonProgressBar } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

// Varying heights for the 13-month stacked bar chart wireframe — a flat row
// wouldn't read as a chart. Tailwind height utilities (no inline style).
const BAR_HEIGHTS = [
  "h-[40%]", "h-[65%]", "h-[35%]", "h-[80%]", "h-[50%]", "h-[70%]", "h-[45%]",
  "h-[90%]", "h-[55%]", "h-[60%]", "h-[38%]", "h-[75%]", "h-[100%]",
];

/**
 * Wireframe of /app/interest: PageHeader, 3-stat grid (YTD interest /
 * projected full-year / opportunity-cost-if-invested), the lifetime +
 * % of take-home card, the biggest-culprit callout, the per-account
 * breakdown card (rows with a mini progress bar), the APR-ranked payoff
 * order card, the stacked monthly bar chart, and the recent-interest-charges
 * card. Conditional callouts (refi/balance-transfer, deductibility) are
 * skipped — this covers the sections that render for any user with data.
 */
export function InterestSkeleton() {
  return (
    <SkeletonScreen
      label="Loading interest"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6"
    >
      <div>
        <Skeleton className="h-3 w-14 mb-2" rounded="sm" />
        <Skeleton className="h-7 w-64" rounded="sm" />
        <Skeleton className="h-3 w-80 mt-2" rounded="sm" tone="subtle" />
      </div>

      {/* YTD / projected / opportunity-cost stat row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Skeleton className="h-24 rounded-2xl" tone="subtle" />
        <SkeletonCard className="p-5">
          <Skeleton className="h-3 w-32 mb-2" rounded="sm" tone="subtle" delay={STAGGER} />
          <Skeleton className="h-6 w-24 mb-1.5" rounded="sm" delay={STAGGER} />
          <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={STAGGER} />
        </SkeletonCard>
        <SkeletonCard className="p-5">
          <Skeleton className="h-3 w-28 mb-2" rounded="sm" tone="subtle" delay={STAGGER * 2} />
          <Skeleton className="h-6 w-24 mb-1.5" rounded="sm" delay={STAGGER * 2} />
          <Skeleton className="h-3 w-24" rounded="sm" tone="subtle" delay={STAGGER * 2} />
        </SkeletonCard>
      </div>

      {/* Lifetime + % of take-home line */}
      <SkeletonCard className="p-5">
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <div>
            <Skeleton className="h-3 w-16 mb-1.5" rounded="sm" tone="subtle" />
            <Skeleton className="h-5 w-24" rounded="sm" />
          </div>
          <div>
            <Skeleton className="h-3 w-24 mb-1.5" rounded="sm" tone="subtle" />
            <Skeleton className="h-5 w-16" rounded="sm" />
          </div>
        </div>
      </SkeletonCard>

      {/* Biggest interest source callout */}
      <div className="bg-amber-50/60 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40 rounded-2xl p-5">
        <Skeleton className="h-3 w-40 mb-2" rounded="sm" tone="subtle" />
        <Skeleton className="h-3.5 w-full mb-1.5" rounded="sm" />
        <Skeleton className="h-3.5 w-2/3" rounded="sm" />
      </div>

      {/* Per-account breakdown */}
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-100 dark:border-white/8">
          <Skeleton className="h-3.5 w-32" rounded="sm" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="px-5 py-3 border-b border-stone-50 dark:border-white/8 last:border-0">
            <div className="flex items-center gap-3 mb-1.5">
              <div className="flex-1">
                <Skeleton className="h-3 w-40 mb-1.5" rounded="sm" delay={i * STAGGER} />
                <Skeleton className="h-2.5 w-24" rounded="sm" tone="subtle" delay={i * STAGGER} />
              </div>
              <Skeleton className="h-3 w-16" rounded="sm" delay={i * STAGGER} />
            </div>
            <SkeletonProgressBar className="h-1" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>

      {/* Pay-off-order (APR ranking) */}
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-100 dark:border-white/8">
          <Skeleton className="h-3.5 w-56" rounded="sm" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="px-5 py-3 border-b border-stone-50 dark:border-white/8 last:border-0 flex items-center gap-3">
            <Skeleton className="h-5 w-4 shrink-0" rounded="sm" tone="subtle" delay={i * STAGGER} />
            <div className="flex-1">
              <Skeleton className="h-3 w-32 mb-1.5" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-2.5 w-56" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
            <Skeleton className="h-3 w-14 shrink-0" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>

      {/* Stacked monthly bar chart — last 13 months */}
      <SkeletonCard className="p-5">
        <div className="flex items-center justify-between mb-4">
          <Skeleton className="h-3.5 w-28" rounded="sm" />
          <Skeleton className="h-3 w-40" rounded="sm" tone="subtle" />
        </div>
        <div className="flex items-end gap-1.5 h-32">
          {BAR_HEIGHTS.map((h, i) => (
            <Skeleton
              key={i}
              className={`flex-1 rounded-t-sm ${h}`}
              tone="subtle"
              delay={i * 40}
            />
          ))}
        </div>
      </SkeletonCard>

      {/* Recent interest charges */}
      <SkeletonCard className="p-0 overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-100 dark:border-white/8">
          <Skeleton className="h-3.5 w-44" rounded="sm" />
        </div>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3 px-5 py-3 border-b border-stone-50 dark:border-white/8 last:border-0">
            <div className="flex-1">
              <Skeleton className="h-3.5 w-32 mb-1.5" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-2.5 w-40" rounded="sm" tone="subtle" delay={i * STAGGER} />
            </div>
            <Skeleton className="h-3.5 w-16 shrink-0" rounded="sm" delay={i * STAGGER} />
          </div>
        ))}
      </SkeletonCard>
    </SkeletonScreen>
  );
}
