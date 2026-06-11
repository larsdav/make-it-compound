import { StyleSheet, View } from "react-native";
import { Skeleton, SkeletonBadge } from "../ui/Skeleton";

/**
 * Mirrors TransactionRow (components/ui/TransactionRow.tsx): 40pt glyph
 * circle, title line, badge + date sub-row, amount. Same minHeight (60pt)
 * and px-4 py-2 padding as the real row so the list doesn't reflow when
 * data lands.
 */
export function TransactionRowSkeleton({ delay }: { delay?: number }) {
  return (
    <View
      style={styles.row}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Skeleton width={40} height={40} borderRadius={20} delay={delay} />
      <View style={styles.middle}>
        <Skeleton width={176} height={16} borderRadius={4} delay={delay} />
        <View style={styles.subRow}>
          <SkeletonBadge delay={delay} />
          <Skeleton width={56} height={12} borderRadius={4} delay={delay} />
        </View>
      </View>
      <Skeleton width={64} height={16} borderRadius={4} delay={delay} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 12,
  },
  middle: {
    flex: 1,
    gap: 6,
  },
  subRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});
