import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";
import { ClientCardSkeleton } from "../ClientCardSkeleton";
import { colors } from "../../../constants/colors";

const STAGGER = 80;

/**
 * Wireframe of the coach dashboard (app/(coach)/index.tsx) after the
 * 2026-07-10 redesign: three-stat strip, the softened onboarding-checklist
 * card (left primary-accent border, not a solid fill), the "Needs
 * attention" heading, a capped handful of compact client rows, and the
 * "View all clients" link — NOT the full searchable roster (that lives on
 * the Clients tab / ClientListSkeleton).
 */
export function CoachDashboardSkeleton() {
  return (
    <SkeletonScreen label="Loading coach dashboard" style={styles.root}>
      <View style={styles.statRow}>
        {[0, 1, 2].map((i) => (
          <StatCardSkeleton key={i} style={styles.flex1} delay={i * STAGGER} />
        ))}
      </View>
      {/* colors.primary is theme-dynamic — read inline, never in the static
          StyleSheet below (that would freeze the light-theme value). */}
      <Card style={[styles.checklistCard, { borderLeftColor: colors.primary }]}>
        <Skeleton width={140} height={12} borderRadius={4} />
        <View style={styles.checklistLines}>
          <Skeleton width="90%" height={14} borderRadius={4} />
          <Skeleton width="70%" height={14} borderRadius={4} />
        </View>
      </Card>
      <Skeleton width={140} height={16} borderRadius={4} />
      {[0, 1, 2].map((i) => (
        <ClientCardSkeleton key={i} delay={i * STAGGER} />
      ))}
      <Skeleton width={160} height={14} borderRadius={4} />
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16 },
  statRow: { flexDirection: "row", gap: 12 },
  flex1: { flex: 1 },
  checklistCard: { borderLeftWidth: 4 },
  checklistLines: { marginTop: 8, gap: 6 },
});
