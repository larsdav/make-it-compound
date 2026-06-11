import { SkeletonScreen } from "../SkeletonScreen";
import { SessionNoteCardSkeleton } from "../SessionNoteCardSkeleton";

const STAGGER = 80;

/** Wireframe of the session-notes list: four note cards. */
export function SessionNotesListSkeleton() {
  return (
    <SkeletonScreen label="Loading session notes" style={{ paddingHorizontal: 16 }}>
      {[0, 1, 2, 3].map((i) => (
        <SessionNoteCardSkeleton key={i} delay={i * STAGGER} />
      ))}
    </SkeletonScreen>
  );
}
