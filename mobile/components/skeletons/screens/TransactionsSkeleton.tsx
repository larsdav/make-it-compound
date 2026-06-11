import { StyleSheet, View } from "react-native";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the transactions list below the (always-rendered) search +
 * filter strip: a date-group header, five rows, a second header, three more
 * rows — a realistic first viewport (8 rows total).
 */
export function TransactionsSkeleton() {
  return (
    <SkeletonScreen label="Loading transactions">
      <View style={styles.groupHeader}>
        <Skeleton width={80} height={12} borderRadius={4} />
      </View>
      {[0, 1, 2, 3, 4].map((i) => (
        <TransactionRowSkeleton key={i} delay={i * STAGGER} />
      ))}
      <View style={styles.groupHeader}>
        <Skeleton width={80} height={12} borderRadius={4} delay={5 * STAGGER} />
      </View>
      {[5, 6, 7].map((i) => (
        <TransactionRowSkeleton key={i} delay={i * STAGGER} />
      ))}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  groupHeader: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 },
});
