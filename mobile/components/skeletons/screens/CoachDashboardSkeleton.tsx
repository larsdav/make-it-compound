import { StyleSheet, View } from "react-native";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";
import { ClientCardSkeleton } from "../ClientCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the coach dashboard (app/(coach)/index.tsx): three-stat
 * strip, clients heading, then client rows at the real ClientCard height.
 */
export function CoachDashboardSkeleton() {
  return (
    <SkeletonScreen label="Loading coach dashboard" style={styles.root}>
      <View style={styles.statRow}>
        {[0, 1, 2].map((i) => (
          <StatCardSkeleton key={i} style={styles.flex1} delay={i * STAGGER} />
        ))}
      </View>
      <Skeleton width={120} height={16} borderRadius={4} />
      {[0, 1, 2, 3].map((i) => (
        <ClientCardSkeleton key={i} delay={i * STAGGER} />
      ))}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16 },
  statRow: { flexDirection: "row", gap: 12 },
  flex1: { flex: 1 },
});
