import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";
import { StatCardSkeleton } from "../StatCardSkeleton";

const STAGGER = 80;

/**
 * Wireframe for the chart-led screens — analytics, forecast, net worth,
 * monthly reports, taxes: stat strip, heading, chart block (height must
 * match the real chart so nothing jumps when data lands), breakdown rows.
 */
export function ChartReportSkeleton({
  label = "Loading",
  chartHeight = 200,
  stats = 2,
  rows = 3,
}: {
  label?: string;
  chartHeight?: number;
  stats?: number;
  rows?: number;
}) {
  return (
    <SkeletonScreen label={label} style={styles.root}>
      {stats > 0 && (
        <View style={styles.statRow}>
          {Array.from({ length: stats }, (_, i) => (
            <StatCardSkeleton key={i} style={styles.flex1} delay={i * STAGGER} />
          ))}
        </View>
      )}
      <Skeleton width={140} height={16} borderRadius={4} />
      <Card>
        <Skeleton width="100%" height={chartHeight} borderRadius={12} />
      </Card>
      <View style={styles.rows}>
        {Array.from({ length: rows }, (_, i) => (
          <View key={i} style={styles.breakdownRow}>
            <Skeleton width={140} height={14} borderRadius={4} delay={i * STAGGER} />
            <Skeleton width={72} height={14} borderRadius={4} delay={i * STAGGER} />
          </View>
        ))}
      </View>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  statRow: { flexDirection: "row", gap: 12 },
  flex1: { flex: 1 },
  rows: { gap: 4 },
  breakdownRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
