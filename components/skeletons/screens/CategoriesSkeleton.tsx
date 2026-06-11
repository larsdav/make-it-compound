import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/settings/categories: inline header + description,
 * manager card, six category rows (glyph + name, kind badge) at the real
 * h-12 row height.
 */
export function CategoriesSkeleton() {
  return (
    <SkeletonScreen
      label="Loading categories"
      className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6"
    >
      <div>
        <Skeleton
          className="h-3 w-16 mb-1 bg-amber-200/60 dark:bg-amber-800/30"
          rounded="sm"
          tone="none"
        />
        <Skeleton className="h-7 w-32 mb-2" rounded="lg" />
        <Skeleton className="h-3 w-64" rounded="sm" tone="subtle" />
      </div>
      <Skeleton className="h-24 rounded-2xl" tone="subtle" />
      <div className="space-y-2">
        {Array.from({ length: 6 }, (_, i) => (
          <div
            key={i}
            className="h-12 bg-white dark:bg-dark-700 rounded-xl border border-stone-200/70 dark:border-dark-300 px-4 flex items-center gap-3"
          >
            <Skeleton className="w-6 h-6 rounded-lg shrink-0" delay={i * STAGGER} />
            <Skeleton className="h-3.5 w-32 flex-1 max-w-[180px]" rounded="sm" delay={i * STAGGER} />
            <Skeleton className="h-5 w-16 rounded-full ml-auto" tone="subtle" delay={i * STAGGER} />
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
