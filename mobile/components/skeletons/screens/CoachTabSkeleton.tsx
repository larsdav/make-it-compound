import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonAvatar, SkeletonBadge } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { SessionNoteCardSkeleton } from "../SessionNoteCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the consumer coach tab in its connected state (the richer
 * of its two states): coach card (avatar, name, credential, status pill),
 * section heading, two session-note cards, two quick-action buttons.
 */
export function CoachTabSkeleton() {
  return (
    <SkeletonScreen label="Loading coach" style={styles.root}>
      <Card>
        <View style={styles.coachRow}>
          <SkeletonAvatar size={56} />
          <View style={styles.coachInfo}>
            <Skeleton width={160} height={18} borderRadius={4} />
            <Skeleton width={120} height={12} borderRadius={4} />
          </View>
          <SkeletonBadge />
        </View>
      </Card>
      <Skeleton width={160} height={16} borderRadius={4} />
      {[0, 1].map((i) => (
        <SessionNoteCardSkeleton key={i} delay={i * STAGGER} />
      ))}
      <View style={styles.actions}>
        <Skeleton width="48%" height={44} borderRadius={12} delay={2 * STAGGER} />
        <Skeleton width="48%" height={44} borderRadius={12} delay={2 * STAGGER} />
      </View>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16, paddingTop: 8 },
  coachRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  coachInfo: { flex: 1, gap: 6 },
  actions: { flexDirection: "row", justifyContent: "space-between" },
});
