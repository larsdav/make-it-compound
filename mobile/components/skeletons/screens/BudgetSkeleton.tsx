import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonProgressBar } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { BudgetCategoryCardSkeleton } from "../BudgetCategoryCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the budget screen below the (always-rendered) month
 * selector: overall total card (progress bar + spent/budgeted line), then
 * four category envelope rows — a typical budget's count.
 */
export function BudgetSkeleton() {
  return (
    <SkeletonScreen label="Loading budget" style={styles.root}>
      <Card>
        <SkeletonProgressBar width="100%" />
        <View style={styles.totalsRow}>
          <Skeleton width={140} height={12} borderRadius={4} />
          <Skeleton width={90} height={12} borderRadius={4} />
        </View>
      </Card>
      {[0, 1, 2, 3].map((i) => (
        <BudgetCategoryCardSkeleton key={i} delay={i * STAGGER} />
      ))}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16 },
  totalsRow: {
    marginTop: 12,
    flexDirection: "row",
    justifyContent: "space-between",
  },
});
