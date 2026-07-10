import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonAvatar, SkeletonBadge } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of the reorganized coach client detail
 * (clients/[id]/index.tsx, 2026-07-10 UI audit): client header card,
 * AI-brief card, this-month budget-summary card, last-session-note card,
 * a 4-tile quick-actions row, and the "More" disclosure bar — everything
 * that collapses behind "More" (top categories, recent transactions,
 * sponsored seat, workflows, exports) is closed by default on the real
 * screen too, so the skeleton doesn't render it.
 */
export function ClientDetailSkeleton() {
  return (
    <SkeletonScreen label="Loading client" style={styles.root}>
      {/* Header */}
      <Card>
        <View style={styles.headerRow}>
          <SkeletonAvatar size={56} />
          <View style={styles.headerInfo}>
            <Skeleton width={160} height={18} borderRadius={4} />
            <Skeleton width={100} height={12} borderRadius={4} />
          </View>
        </View>
      </Card>

      {/* AI pre-session brief */}
      <Card>
        <Skeleton width={100} height={12} borderRadius={4} />
        <View style={styles.lines}>
          <Skeleton width="100%" height={14} borderRadius={4} delay={STAGGER} />
          <Skeleton width="75%" height={14} borderRadius={4} delay={STAGGER} />
        </View>
      </Card>

      {/* This month's budget summary */}
      <Card>
        <Skeleton width={180} height={12} borderRadius={4} delay={2 * STAGGER} />
        <View style={styles.lines}>
          <Skeleton width={140} height={24} borderRadius={4} delay={2 * STAGGER} />
          <Skeleton width={110} height={14} borderRadius={4} delay={2 * STAGGER} />
        </View>
      </Card>

      {/* Last session note */}
      <Card>
        <View style={styles.noteHeaderRow}>
          <Skeleton width={140} height={16} borderRadius={4} delay={3 * STAGGER} />
          <SkeletonBadge delay={3 * STAGGER} />
        </View>
        <View style={styles.lines}>
          <Skeleton width="100%" height={12} borderRadius={4} delay={3 * STAGGER} />
          <Skeleton width="60%" height={12} borderRadius={4} delay={3 * STAGGER} />
        </View>
      </Card>

      {/* Quick actions */}
      <View style={styles.tileRow}>
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} style={styles.tile}>
            <View style={styles.tileInner}>
              <Skeleton width={22} height={22} borderRadius={11} delay={4 * STAGGER + i * STAGGER} />
              <Skeleton width={44} height={10} borderRadius={4} delay={4 * STAGGER + i * STAGGER} />
            </View>
          </Card>
        ))}
      </View>

      {/* "More" disclosure bar */}
      <Skeleton width="100%" height={48} borderRadius={16} delay={5 * STAGGER} />
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerInfo: { flex: 1, gap: 6 },
  lines: { marginTop: 8, gap: 6 },
  noteHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  tileRow: { flexDirection: "row", gap: 8 },
  tile: { flex: 1, paddingHorizontal: 6 },
  tileInner: { alignItems: "center", gap: 4, minHeight: 44, justifyContent: "center" },
});
