import { Skeleton } from "@/components/ui/skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { SessionNoteCardSkeleton } from "../SessionNoteCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of /coach/clients/[id]/notes: heading + "new session" button,
 * then four note cards.
 */
export function SessionNotesListSkeleton() {
  return (
    <SkeletonScreen
      label="Loading session notes"
      className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
    >
      <div className="mb-6 flex items-center justify-between gap-4">
        <Skeleton className="h-7 w-44" rounded="sm" />
        <Skeleton className="h-9 w-36 rounded-xl shrink-0" />
      </div>
      <div className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <SessionNoteCardSkeleton key={i} delay={i * STAGGER} />
        ))}
      </div>
    </SkeletonScreen>
  );
}
