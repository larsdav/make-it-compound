import { Skeleton, SkeletonAvatar, SkeletonCard } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of /app/find-a-coach: header + description, a row of specialty
 * filter chips (CoachDirectory renders these between the header and the
 * card grid), then a 2-col grid of four coach directory cards (avatar,
 * name + credential, two bio lines, CTA).
 */
export function FindACoachSkeleton() {
  return (
    <SkeletonScreen
      label="Loading coach directory"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      <div className="mb-6">
        <Skeleton className="h-3 w-20 mb-2" rounded="sm" />
        <Skeleton className="h-7 w-40 mb-2" rounded="sm" />
        <Skeleton className="h-4 w-80" rounded="sm" tone="subtle" />
      </div>

      {/* Specialty filter chips */}
      <div className="flex flex-wrap gap-2 mb-6">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton
            key={i}
            className={`h-7 rounded-full ${i === 0 ? "w-12" : "w-20"}`}
            tone="subtle"
            delay={i * STAGGER}
          />
        ))}
      </div>

      <ul className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <li key={i}>
            <SkeletonCard className="p-6">
              <div className="flex items-start gap-4 mb-3">
                <SkeletonAvatar size="lg" delay={i * STAGGER} />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-32" rounded="sm" delay={i * STAGGER} />
                  <Skeleton className="h-3 w-44" rounded="sm" tone="subtle" delay={i * STAGGER} />
                </div>
              </div>
              <Skeleton className="h-3 w-full mb-1" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-3 w-5/6 mb-4" rounded="sm" tone="subtle" delay={i * STAGGER} />
              <Skeleton className="h-9 w-full rounded-xl" delay={i * STAGGER} />
            </SkeletonCard>
          </li>
        ))}
      </ul>
    </SkeletonScreen>
  );
}
