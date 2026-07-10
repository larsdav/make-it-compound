import { SkeletonScreen } from "../SkeletonScreen";
import { ClientCardSkeleton } from "../ClientCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the coach client list below the (always-rendered) search
 * bar: seven client rows — fills a typical phone viewport. The real screen
 * renders `<ClientCard variant="expanded">`, so the skeleton rows match
 * that (taller) height.
 */
export function ClientListSkeleton() {
  return (
    <SkeletonScreen label="Loading clients" style={{ paddingHorizontal: 16 }}>
      {[0, 1, 2, 3, 4, 5, 6].map((i) => (
        <ClientCardSkeleton key={i} variant="expanded" delay={i * STAGGER} />
      ))}
    </SkeletonScreen>
  );
}
