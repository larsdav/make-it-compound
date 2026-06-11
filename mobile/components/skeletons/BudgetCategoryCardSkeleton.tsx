import { StyleSheet, View } from "react-native";
import { Card } from "../ui/Card";
import { Skeleton, SkeletonProgressBar } from "../ui/Skeleton";

/**
 * Mirrors CategoryCard (components/ui/CategoryCard.tsx).
 *  • full    — budget screen list row (~108pt with margin): glyph + name +
 *              amounts line, progress bar, remaining line.
 *  • compact — dashboard horizontal-rail tile (width 140).
 */
export function BudgetCategoryCardSkeleton({
  variant = "full",
  delay,
}: {
  variant?: "full" | "compact";
  delay?: number;
}) {
  if (variant === "compact") {
    return (
      <Card style={styles.compact}>
        <Skeleton width={32} height={32} borderRadius={10} delay={delay} />
        <View style={styles.gapSm}>
          <Skeleton width="80%" height={14} borderRadius={4} delay={delay} />
        </View>
        <View style={styles.gapSm}>
          <SkeletonProgressBar delay={delay} />
        </View>
        <View style={styles.gapXs}>
          <Skeleton width="70%" height={12} borderRadius={4} delay={delay} />
        </View>
      </Card>
    );
  }

  return (
    <Card style={styles.full}>
      <View style={styles.headerRow}>
        <View style={styles.nameGroup}>
          <Skeleton width={32} height={32} borderRadius={10} delay={delay} />
          <Skeleton width={120} height={16} borderRadius={4} delay={delay} />
        </View>
        <Skeleton width={96} height={16} borderRadius={4} delay={delay} />
      </View>
      <View style={styles.gapSm}>
        <SkeletonProgressBar delay={delay} />
      </View>
      <View style={styles.gapSm}>
        <Skeleton width={88} height={12} borderRadius={4} delay={delay} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  compact: { width: 140, marginRight: 12 },
  full: { marginBottom: 10 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  nameGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  gapSm: { marginTop: 8 },
  gapXs: { marginTop: 4 },
});
