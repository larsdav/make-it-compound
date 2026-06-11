import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonProgressBar } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe for the card-list screens that share one row anatomy — goals,
 * debts, bills, subscriptions, notifications: title + sub-line (and an
 * optional progress bar), trailing value. Configure `rows`/`progress` to
 * match the screen; counts default to a realistic 3.
 */
export function CardListSkeleton({
  label = "Loading",
  rows = 3,
  progress = false,
  headerLine = false,
}: {
  label?: string;
  rows?: number;
  /** Render the progress bar the goals/debts cards carry. */
  progress?: boolean;
  /** Leading summary line (e.g. section heading or total). */
  headerLine?: boolean;
}) {
  return (
    <SkeletonScreen label={label} style={styles.root}>
      {headerLine && <Skeleton width={160} height={16} borderRadius={4} />}
      {Array.from({ length: rows }, (_, i) => (
        <Card key={i} style={styles.card}>
          <View style={styles.headerRow}>
            <View style={styles.titleGroup}>
              <Skeleton width={160} height={16} borderRadius={4} delay={i * STAGGER} />
              <Skeleton width={110} height={12} borderRadius={4} delay={i * STAGGER} />
            </View>
            <Skeleton width={72} height={16} borderRadius={4} delay={i * STAGGER} />
          </View>
          {progress && (
            <View style={styles.progress}>
              <SkeletonProgressBar delay={i * STAGGER} />
              <Skeleton width={120} height={12} borderRadius={4} delay={i * STAGGER} />
            </View>
          )}
        </Card>
      ))}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  card: { marginBottom: 0 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  titleGroup: { flex: 1, gap: 6, paddingRight: 8 },
  progress: { marginTop: 12, gap: 8 },
});
