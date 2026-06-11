import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/settings/rules: inline header + description, summary
 * card, four rule rows (match text, category chip) at the real h-12 height.
 */
export function RulesSkeleton() {
  return (
    <SkeletonScreen
      label="Loading rules"
      className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6"
    >
      <div>
        <Skeleton
          className="h-3 w-16 mb-1 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className="h-7 w-56 mb-2" rounded="lg" />
        <Skeleton className="h-3 w-80" rounded="sm" tone="subtle" />
      </div>
      <Skeleton className="h-24 rounded-2xl" tone="subtle" />
      <div className="space-y-2">
        {Array.from({ length: 4 }, (_, i) => (
          <div
            key={i}
            className="h-12 bg-white dark:bg-dark-700 rounded-xl border border-stone-200/70 dark:border-dark-300 px-4 flex items-center gap-3"
          >
            <Skeleton className="h-3.5 w-44 flex-1 max-w-[260px]" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-5 w-24 rounded-full ml-auto" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
