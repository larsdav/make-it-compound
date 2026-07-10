import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the budget category detail screen ((app)/budget/category/[id]
 * — the promoted former CategorySheet): icon + name title, monthly-target
 * input, rollover row, savings-target progress, the 6-month bar chart, and a
 * few recent-transaction rows.
 */
export function CategoryDetailSkeleton() {
  return (
    <SkeletonScreen label="Loading category" style={styles.root}>
      <View style={styles.titleRow}>
        <Skeleton width={32} height={32} borderRadius={8} />
        <Skeleton width={160} height={22} borderRadius={4} />
      </View>

      <Card>
        <Skeleton width={120} height={12} borderRadius={4} />
        <View style={styles.mt}>
          <Skeleton width="100%" height={48} borderRadius={12} />
        </View>
        <View style={styles.rolloverRow}>
          <Skeleton width={160} height={14} borderRadius={4} />
          <Skeleton width={44} height={26} borderRadius={13} />
        </View>
      </Card>

      <Card>
        <Skeleton width={110} height={12} borderRadius={4} />
        <View style={styles.mt}>
          <Skeleton width="100%" height={8} borderRadius={4} />
        </View>
        <View style={styles.mtXs}>
          <Skeleton width={200} height={12} borderRadius={4} />
        </View>
      </Card>

      <Skeleton width={110} height={14} borderRadius={4} />
      <View style={styles.chartRow}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <View key={i} style={styles.chartBarWrap}>
            <Skeleton width="100%" height={40 + (i % 3) * 20} borderRadius={4} delay={i * STAGGER} />
            <Skeleton width={20} height={10} borderRadius={4} delay={i * STAGGER} />
          </View>
        ))}
      </View>

      <Skeleton width={140} height={14} borderRadius={4} />
      <Card style={styles.listCard}>
        {[0, 1, 2].map((i) => (
          <TransactionRowSkeleton key={i} delay={i * STAGGER} />
        ))}
      </Card>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16, paddingBottom: 32 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  mt: { marginTop: 10 },
  mtXs: { marginTop: 4 },
  rolloverRow: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  chartRow: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 8, height: 120 },
  chartBarWrap: { flex: 1, alignItems: "center", gap: 4, justifyContent: "flex-end" },
  listCard: { paddingHorizontal: 0, paddingVertical: 4 },
});
