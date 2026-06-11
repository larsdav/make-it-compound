import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";
import { BudgetCategoryCardSkeleton } from "../BudgetCategoryCardSkeleton";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the consumer dashboard (app/(app)/index.tsx): greeting
 * header, spent-this-month hero card with the 120pt progress arc, safe-to-
 * spend card, 2×2 quick-stat grid, quick-link chip rail, top-category tile
 * rail, five recent-transaction rows. The most-seen skeleton in the app —
 * keep it in lockstep with the real screen.
 */
export function DashboardSkeleton() {
  return (
    <SkeletonScreen label="Loading dashboard" style={styles.root}>
      {/* Greeting + notification/settings icons */}
      <View style={styles.headerRow}>
        <Skeleton width={180} height={24} borderRadius={4} />
        <View style={styles.headerIcons}>
          <Skeleton width={32} height={32} borderRadius={16} />
          <Skeleton width={32} height={32} borderRadius={16} />
        </View>
      </View>

      {/* Spent-this-month hero with progress arc */}
      <Card>
        <View style={styles.hero}>
          <Skeleton width={120} height={14} borderRadius={4} />
          <Skeleton width={160} height={36} borderRadius={4} />
          <Skeleton width={120} height={120} borderRadius={60} />
          <Skeleton width={140} height={12} borderRadius={4} />
        </View>
      </Card>

      {/* Safe to spend */}
      <Card>
        <Skeleton width={100} height={12} borderRadius={4} />
        <View style={styles.mtSm}>
          <Skeleton width={140} height={24} borderRadius={4} />
        </View>
        <View style={styles.mtXs}>
          <Skeleton width={200} height={12} borderRadius={4} />
        </View>
      </Card>

      {/* Quick stats 2×2 */}
      <View style={styles.statRow}>
        <StatCardSkeleton style={styles.flex1} delay={STAGGER} />
        <StatCardSkeleton style={styles.flex1} delay={STAGGER} />
      </View>
      <View style={styles.statRow}>
        <StatCardSkeleton style={styles.flex1} delay={STAGGER * 2} />
        <StatCardSkeleton style={styles.flex1} delay={STAGGER * 2} />
      </View>

      {/* Quick-link chips */}
      <View style={styles.chipRow}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} width={88} height={38} borderRadius={19} delay={i * STAGGER} />
        ))}
      </View>

      {/* Top categories rail */}
      <Skeleton width={130} height={16} borderRadius={4} />
      <View style={styles.tileRow}>
        {[0, 1, 2].map((i) => (
          <BudgetCategoryCardSkeleton key={i} variant="compact" delay={i * STAGGER} />
        ))}
      </View>

      {/* Recent transactions */}
      <Skeleton width={150} height={16} borderRadius={4} />
      <Card style={styles.listCard}>
        {[0, 1, 2, 3, 4].map((i) => (
          <TransactionRowSkeleton key={i} delay={i * STAGGER} />
        ))}
      </Card>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16, paddingBottom: 32 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
  },
  headerIcons: { flexDirection: "row", gap: 12 },
  hero: { alignItems: "center", gap: 12, paddingVertical: 8 },
  statRow: { flexDirection: "row", gap: 12 },
  chipRow: { flexDirection: "row", gap: 8 },
  tileRow: { flexDirection: "row" },
  listCard: { paddingHorizontal: 0, paddingVertical: 4 },
  flex1: { flex: 1 },
  mtSm: { marginTop: 8 },
  mtXs: { marginTop: 4 },
});
