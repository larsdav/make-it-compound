import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonAvatar, SkeletonBadge } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";
import { TransactionRowSkeleton } from "../TransactionRowSkeleton";

const STAGGER = 80;

/**
 * Wireframe of the coach client detail (clients/[id]/index.tsx): client
 * header card (avatar, name, plan badge), session-brief card, stat tile
 * rail, recent-activity card with transaction rows.
 */
export function ClientDetailSkeleton() {
  return (
    <SkeletonScreen label="Loading client" style={styles.root}>
      <Card>
        <View style={styles.headerRow}>
          <SkeletonAvatar size={56} />
          <View style={styles.headerInfo}>
            <Skeleton width={160} height={18} borderRadius={4} />
            <Skeleton width={100} height={12} borderRadius={4} />
          </View>
          <SkeletonBadge />
        </View>
      </Card>
      <Card>
        <Skeleton width={100} height={12} borderRadius={4} />
        <View style={styles.briefLines}>
          <Skeleton width="100%" height={14} borderRadius={4} />
          <Skeleton width="75%" height={14} borderRadius={4} />
        </View>
      </Card>
      <View style={styles.tileRow}>
        {[0, 1, 2].map((i) => (
          <StatCardSkeleton key={i} style={styles.tile} delay={i * STAGGER} />
        ))}
      </View>
      <Skeleton width={130} height={16} borderRadius={4} />
      <Card style={styles.listCard}>
        {[0, 1, 2].map((i) => (
          <TransactionRowSkeleton key={i} delay={i * STAGGER} />
        ))}
      </Card>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerInfo: { flex: 1, gap: 6 },
  briefLines: { marginTop: 8, gap: 6 },
  tileRow: { flexDirection: "row", gap: 12 },
  tile: { width: 140 },
  listCard: { paddingHorizontal: 0, paddingVertical: 4 },
});
