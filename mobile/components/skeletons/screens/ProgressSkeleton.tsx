import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe for the Progress screen (app/(app)/progress.tsx): score card
 * (label + delta chip + big number + sparkline), two streak cards, a badge
 * shelf (two rows of circular badges), and three recent-win rows. Mirrors
 * the loaded layout so content fills in rather than swapping a different-
 * looking UI.
 */
export function ProgressSkeleton() {
  return (
    <SkeletonScreen label="Loading your progress" style={styles.root}>
      {/* Score block */}
      <Card>
        <View style={styles.scoreHeader}>
          <Skeleton width={100} height={12} borderRadius={4} />
          <Skeleton width={72} height={22} borderRadius={11} />
        </View>
        <View style={styles.mt10}>
          <Skeleton width={140} height={40} borderRadius={6} />
        </View>
        <View style={styles.mt12}>
          <Skeleton width="100%" height={56} borderRadius={8} />
        </View>
      </Card>

      {/* Streak cards */}
      <View style={styles.row}>
        <Card style={styles.flex1}>
          <Skeleton width="80%" height={12} borderRadius={4} />
          <View style={styles.mt10}>
            <Skeleton width={40} height={28} borderRadius={4} />
          </View>
          <View style={styles.mt6}>
            <Skeleton width="90%" height={11} borderRadius={4} />
          </View>
        </Card>
        <Card style={styles.flex1}>
          <Skeleton width="80%" height={12} borderRadius={4} />
          <View style={styles.mt10}>
            <Skeleton width={40} height={28} borderRadius={4} />
          </View>
          <View style={styles.mt6}>
            <Skeleton width="90%" height={11} borderRadius={4} />
          </View>
        </Card>
      </View>

      {/* Badge shelf */}
      <Skeleton width={90} height={16} borderRadius={4} />
      <View style={styles.badgeGrid}>
        {Array.from({ length: 8 }, (_, i) => (
          <View key={i} style={styles.badgeCell}>
            <Skeleton width={56} height={56} borderRadius={28} delay={i * STAGGER} />
            <View style={styles.mt6}>
              <Skeleton width={52} height={10} borderRadius={4} delay={i * STAGGER} />
            </View>
          </View>
        ))}
      </View>

      {/* Recent wins */}
      <Skeleton width={110} height={16} borderRadius={4} />
      {[0, 1, 2].map((i) => (
        <Card key={i} style={styles.winRow}>
          <Skeleton width="65%" height={14} borderRadius={4} delay={i * STAGGER} />
          <View style={styles.mt6}>
            <Skeleton width="90%" height={12} borderRadius={4} delay={i * STAGGER} />
          </View>
        </Card>
      ))}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 },
  scoreHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  row: { flexDirection: "row", gap: 12 },
  flex1: { flex: 1 },
  mt6: { marginTop: 6 },
  mt10: { marginTop: 10 },
  mt12: { marginTop: 12 },
  badgeGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  badgeCell: { width: 68, alignItems: "center" },
  winRow: { marginBottom: 0 },
});
