import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";
import { BudgetCategoryCardSkeleton } from "../BudgetCategoryCardSkeleton";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the consumer dashboard (app/(app)/index.tsx): TabHeader
 * (greeting + bell/gear icons), the merged hero card (safe-to-spend headline
 * stack on the left, 80pt progress arc on the right, a spend/budgeted caption
 * and days-left line below), quick-link chip rail, 1×3 quick-stat row
 * (Income / Saved / Net worth),
 * method-section band, top-category tile rail, five recent-transaction rows,
 * and the "For you" carousel slot. The most-seen skeleton in the app — keep
 * it in lockstep with the real screen.
 */
export function DashboardSkeleton() {
  return (
    <SkeletonScreen label="Loading dashboard" style={styles.root}>
      {/* TabHeader: greeting title + notification/settings icons */}
      <View style={styles.headerRow}>
        <Skeleton width={180} height={24} borderRadius={4} />
        <View style={styles.headerIcons}>
          <Skeleton width={32} height={32} borderRadius={16} />
          <Skeleton width={32} height={32} borderRadius={16} />
        </View>
      </View>

      {/* Merged hero: safe-to-spend headline (left) + 80pt arc (right),
          days-left line underneath */}
      <Card>
        <View style={styles.heroRow}>
          <View style={styles.heroText}>
            <Skeleton width={110} height={12} borderRadius={4} />
            <Skeleton width={160} height={36} borderRadius={4} />
            <Skeleton width={190} height={12} borderRadius={4} />
          </View>
          <Skeleton width={80} height={80} borderRadius={40} />
        </View>
        <View style={styles.heroFooter}>
          <Skeleton width={220} height={12} borderRadius={4} />
          <View style={styles.mtXs}>
            <Skeleton width={130} height={12} borderRadius={4} />
          </View>
        </View>
      </Card>

      {/* Quick-link chips (directly below the hero) */}
      <View style={styles.chipRow}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} width={88} height={38} borderRadius={19} delay={i * STAGGER} />
        ))}
      </View>

      {/* Quick stats — one 1×3 row (Income / Saved / Net worth) */}
      <View style={styles.statRow}>
        <StatCardSkeleton style={styles.flex1} delay={STAGGER} />
        <StatCardSkeleton style={styles.flex1} delay={STAGGER} />
        <StatCardSkeleton style={styles.flex1} delay={STAGGER} />
      </View>

      {/* Health-score / method-section band */}
      <Card>
        <Skeleton width={140} height={14} borderRadius={4} delay={STAGGER} />
        <View style={styles.mtSm}>
          <Skeleton width="100%" height={10} borderRadius={5} delay={STAGGER} />
        </View>
        <View style={styles.mtXs}>
          <Skeleton width={180} height={12} borderRadius={4} delay={STAGGER} />
        </View>
      </Card>

      {/* Top categories rail */}
      <Skeleton width={130} height={14} borderRadius={4} />
      <View style={styles.tileRow}>
        {[0, 1, 2].map((i) => (
          <BudgetCategoryCardSkeleton key={i} variant="compact" delay={i * STAGGER} />
        ))}
      </View>

      {/* Recent transactions */}
      <Skeleton width={150} height={14} borderRadius={4} />
      <Card style={styles.listCard}>
        {[0, 1, 2, 3, 4].map((i) => (
          <TransactionRowSkeleton key={i} delay={i * STAGGER} />
        ))}
      </Card>

      {/* "For you" carousel slot — one full slide, a second peeking */}
      <Skeleton width={70} height={14} borderRadius={4} />
      <View style={styles.forYouRow}>
        <Card style={styles.forYouCard}>
          <Skeleton width={180} height={14} borderRadius={4} delay={STAGGER} />
          <View style={styles.mtSm}>
            <Skeleton width="100%" height={12} borderRadius={4} delay={STAGGER} />
          </View>
          <View style={styles.mtXs}>
            <Skeleton width={160} height={12} borderRadius={4} delay={STAGGER} />
          </View>
        </Card>
        <Card style={styles.forYouPeek}>
          <Skeleton width={80} height={14} borderRadius={4} delay={STAGGER * 2} />
          <View style={styles.mtSm}>
            <Skeleton width="100%" height={12} borderRadius={4} delay={STAGGER * 2} />
          </View>
        </Card>
      </View>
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
  heroRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  heroText: { flex: 1, gap: 8, paddingRight: 12 },
  heroFooter: { marginTop: 12 },
  chipRow: { flexDirection: "row", gap: 8 },
  statRow: { flexDirection: "row", gap: 12 },
  tileRow: { flexDirection: "row" },
  listCard: { paddingHorizontal: 0, paddingVertical: 4 },
  forYouRow: { flexDirection: "row", gap: 12, overflow: "hidden" },
  forYouCard: { width: 300 },
  forYouPeek: { flex: 1 },
  flex1: { flex: 1 },
  mtSm: { marginTop: 8 },
  mtXs: { marginTop: 4 },
});
