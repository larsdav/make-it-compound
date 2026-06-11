import { StyleSheet, View } from "react-native";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { AccountCardSkeleton } from "../AccountCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the accounts screen: total-balance header line, three
 * account cards, then the connect-bank button block at its real height.
 */
export function AccountsSkeleton() {
  return (
    <SkeletonScreen label="Loading accounts" style={styles.root}>
      <View style={styles.header}>
        <Skeleton width={120} height={12} borderRadius={4} />
        <View style={styles.amount}>
          <Skeleton width={160} height={28} borderRadius={4} />
        </View>
      </View>
      {[0, 1, 2].map((i) => (
        <AccountCardSkeleton key={i} delay={i * STAGGER} />
      ))}
      <Skeleton width="100%" height={48} borderRadius={12} delay={3 * STAGGER} />
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 8, paddingHorizontal: 16, paddingTop: 8 },
  header: { paddingVertical: 4 },
  amount: { marginTop: 6 },
});
