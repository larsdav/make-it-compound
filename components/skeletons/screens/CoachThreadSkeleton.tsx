import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/coach-thread: title, six alternating chat bubbles
 * (incoming left / outgoing right, the outgoing ones in the emerald wash),
 * composer block.
 */
export function CoachThreadSkeleton() {
  return (
    <SkeletonScreen
      label="Loading messages"
      className="max-w-2xl mx-auto px-4 sm:px-6 py-6 sm:py-10"
    >
      <Skeleton className="h-7 w-44 mb-6" rounded="sm" />
      <div className="space-y-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton
            key={i}
            className={`h-16 rounded-2xl ${
              i % 2 === 0
                ? "mr-16"
                : "ml-16 bg-emerald-50 dark:bg-emerald-950/30"
            }`}
            tone={i % 2 === 0 ? "subtle" : "none"}
            delay={i * STAGGER}
          />
        ))}
      </div>
      <Skeleton className="mt-6 h-24 rounded-2xl" tone="subtle" />
    </SkeletonScreen>
  );
}
