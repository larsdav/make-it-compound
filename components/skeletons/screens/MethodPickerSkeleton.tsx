import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/onboarding/method: centered heading + explainer, then a
 * 2×2 grid of method cards (title, two description lines, a "good for" line,
 * and a pick button).
 */
export function MethodPickerSkeleton() {
  return (
    <SkeletonScreen
      label="Loading budget methods"
      className="min-h-screen flex items-start justify-center px-4 py-12"
    >
      <div className="w-full max-w-3xl">
        <div className="text-center mb-8">
          <Skeleton className="h-7 w-72 mx-auto mb-3" rounded="sm" />
          <Skeleton className="h-4 w-96 max-w-full mx-auto" rounded="sm" tone="subtle" />
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
              <Skeleton className="h-5 w-36 mb-3" rounded="sm" delay={i * STAGGER} />
              <Skeleton className="h-4 w-full mb-1.5" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-4 w-5/6 mb-3" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-3 w-3/4 mb-5" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-11 w-28" rounded="lg" delay={i * STAGGER} />
            </div>
          ))}
        </div>
      </div>
    </SkeletonScreen>
  );
}
