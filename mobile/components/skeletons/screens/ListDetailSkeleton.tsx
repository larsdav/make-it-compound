import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonProgressBar } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe for detail screens reached from a card list (goal detail, debt
 * detail, report month): title block, hero card with amount + progress,
 * then detail rows.
 */
export function ListDetailSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <SkeletonScreen label={label} style={styles.root}>
      <View style={styles.title}>
        <Skeleton width={200} height={24} borderRadius={4} />
        <Skeleton width={120} height={12} borderRadius={4} />
      </View>
      <Card>
        <Skeleton width={100} height={12} borderRadius={4} />
        <View style={styles.amount}>
          <Skeleton width={160} height={32} borderRadius={4} />
        </View>
        <View style={styles.progress}>
          <SkeletonProgressBar />
          <Skeleton width={140} height={12} borderRadius={4} />
        </View>
      </Card>
      {[0, 1, 2].map((i) => (
        <Card key={i} style={styles.detail}>
          <Skeleton width={100} height={14} borderRadius={4} delay={i * STAGGER} />
          <Skeleton width={140} height={14} borderRadius={4} delay={i * STAGGER} />
        </Card>
      ))}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  title: { gap: 6, paddingVertical: 4 },
  amount: { marginTop: 8 },
  progress: { marginTop: 12, gap: 8 },
  detail: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
