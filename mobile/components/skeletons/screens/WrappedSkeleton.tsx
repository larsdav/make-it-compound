import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe for the Compound Wrapped screen: hero block, a 2-column grid of
 * stat tiles (4 — a realistic count for a full year), then the share card.
 * Mirrors the loaded layout in app/(app)/wrapped.tsx so content fills in
 * rather than swapping a different-looking UI.
 */
export function WrappedSkeleton() {
  return (
    <SkeletonScreen label="Loading your Wrapped" style={styles.root}>
      {/* Hero */}
      <Card>
        <Skeleton width={120} height={12} borderRadius={4} />
        <View style={styles.mt10}>
          <Skeleton width={220} height={28} borderRadius={6} />
        </View>
        <View style={styles.mt10}>
          <Skeleton width="90%" height={14} borderRadius={4} />
        </View>
      </Card>
      {/* Stat tiles */}
      <View style={styles.grid}>
        {Array.from({ length: 4 }, (_, i) => (
          <StatCardSkeleton key={i} style={styles.tile} delay={i * STAGGER} />
        ))}
      </View>
      {/* Share section */}
      <Card>
        <Skeleton width={160} height={16} borderRadius={4} />
        <View style={styles.mt10}>
          <Skeleton width="100%" height={14} borderRadius={4} />
        </View>
        <View style={styles.mt10}>
          <Skeleton width="100%" height={44} borderRadius={12} />
        </View>
      </Card>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  tile: { flexBasis: "47%", flexGrow: 1 },
  mt10: { marginTop: 10 },
});
