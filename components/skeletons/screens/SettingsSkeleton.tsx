import { Skeleton, SkeletonCard, SkeletonText } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of the /app/settings hub: page title, then three section cards
 * (heading + three label/value rows each — the list-of-rows anatomy of the
 * real settings groups).
 */
export function SettingsSkeleton() {
  return (
    <SkeletonScreen label="Loading settings" className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8">
      <Skeleton className="h-8 w-28 mb-6" rounded="lg" />
      {[0, 1, 2].map((g) => (
        <SkeletonCard key={g} className="p-5 mb-4">
          <Skeleton className="h-3 w-24 mb-4" rounded="sm" tone="subtle" delay={g * STAGGER} />
          <div className="space-y-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center justify-between">
                <SkeletonText className="w-32" delay={(g * 3 + i) * STAGGER} />
                <SkeletonText className="w-20" tone="subtle" delay={(g * 3 + i) * STAGGER} />
              </div>
            ))}
          </div>
        </SkeletonCard>
      ))}
    </SkeletonScreen>
  );
}

/**
 * Wireframe shared by the settings *detail* pages (account, billing, coach,
 * data, notifications, security, household): inline header + form/section
 * cards. The detail pages share one anatomy; `cards` tunes the count.
 */
export function SettingsDetailSkeleton({
  label = "Loading settings",
  titleWidth = "w-40",
  cards = 2,
}: {
  label?: string;
  titleWidth?: string;
  cards?: number;
}) {
  return (
    <SkeletonScreen label={label} className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <Skeleton
          className="h-3 w-16 mb-1 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className={`h-7 ${titleWidth} mb-2`} rounded="lg" />
        <Skeleton className="h-3 w-64" rounded="sm" tone="subtle" />
      </div>
      {Array.from({ length: cards }, (_, i) => (
        <SkeletonCard key={i} className="p-5">
          <Skeleton className="h-4 w-32 mb-4" rounded="sm" delay={i * STAGGER} />
          <div className="space-y-3">
            <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={i * STAGGER} />
            <Skeleton className="h-10 w-full rounded-xl" tone="subtle" delay={i * STAGGER} />
          </div>
        </SkeletonCard>
      ))}
    </SkeletonScreen>
  );
}
