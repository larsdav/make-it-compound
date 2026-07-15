import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonBadge } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of the transaction detail screen: centered amount hero
 * (amount, merchant, statement line, date), then the detail cards
 * (account/category rows, notes editor block, plus the additive
 * split/transfer/recurring/history-style cards from the 2026-07-15 detail
 * widen) at the real cards' approximate heights.
 */
export function TransactionDetailSkeleton() {
  return (
    <SkeletonScreen label="Loading transaction" style={styles.root}>
      <View style={styles.hero}>
        <Skeleton width={160} height={40} borderRadius={4} />
        <Skeleton width={220} height={22} borderRadius={4} />
        <Skeleton width={140} height={12} borderRadius={4} />
        <Skeleton width={180} height={14} borderRadius={4} />
      </View>
      {[0, 1].map((i) => (
        <Card key={i} style={styles.detailCard}>
          <View style={styles.detailRow}>
            <Skeleton width={80} height={14} borderRadius={4} delay={i * STAGGER} />
            <SkeletonBadge delay={i * STAGGER} />
          </View>
        </Card>
      ))}
      <Card>
        <Skeleton width={60} height={14} borderRadius={4} delay={2 * STAGGER} />
        <View style={styles.notesArea}>
          <Skeleton width="100%" height={72} borderRadius={12} delay={2 * STAGGER} />
        </View>
      </Card>
      {/* Approximates an optional card that may render when present (split /
          transfer / recurring) — a short title line + one detail row. */}
      <Card style={styles.detailCard}>
        <View style={styles.stackedRow}>
          <Skeleton width={140} height={14} borderRadius={4} delay={3 * STAGGER} />
          <Skeleton width="90%" height={12} borderRadius={4} delay={3 * STAGGER} />
        </View>
      </Card>
      {/* Approximates the merchant-history card: a summary line + a couple of
          recent-transaction rows. */}
      <Card>
        <Skeleton width={160} height={14} borderRadius={4} delay={4 * STAGGER} />
        <View style={styles.historySummary}>
          <Skeleton width="70%" height={12} borderRadius={4} delay={4 * STAGGER} />
        </View>
        {[0, 1].map((i) => (
          <View key={i} style={styles.detailRow}>
            <Skeleton width={70} height={12} borderRadius={4} delay={(5 + i) * STAGGER} />
            <Skeleton width={60} height={12} borderRadius={4} delay={(5 + i) * STAGGER} />
          </View>
        ))}
      </Card>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12, paddingHorizontal: 16, paddingTop: 24 },
  hero: { alignItems: "center", gap: 16, marginBottom: 8 },
  detailCard: { justifyContent: "center", minHeight: 72 },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
  },
  stackedRow: { gap: 8 },
  notesArea: { marginTop: 8 },
  historySummary: { marginTop: 6, marginBottom: 4 },
});
