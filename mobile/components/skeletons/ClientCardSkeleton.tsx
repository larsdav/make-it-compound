import { StyleSheet, View } from "react-native";
import { Card } from "../ui/Card";
import { Skeleton, SkeletonAvatar } from "../ui/Skeleton";

export interface ClientCardSkeletonProps {
  /** Mirrors ClientCard's variant — `compact` (dashboard "Needs attention"
   *  rows: name + subline only) vs `expanded` (full Clients roster: adds the
   *  method-summary line + plan-tier/connected-since line). Sizing each
   *  variant to its real card keeps rows from visibly growing on load. */
  variant?: "compact" | "expanded";
  delay?: number;
}

/**
 * Mirrors ClientCard (components/ui/ClientCard.tsx): 44pt initials avatar,
 * health dot + name line, last-session sub-line, chevron, plus (expanded
 * only) a method-summary line and a plan-tier/connected-since line.
 */
export function ClientCardSkeleton({ variant = "compact", delay }: ClientCardSkeletonProps) {
  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <SkeletonAvatar size={44} delay={delay} />
        <View style={styles.middle}>
          <Skeleton width={160} height={16} borderRadius={4} delay={delay} />
          <Skeleton width={120} height={12} borderRadius={4} delay={delay} />
          {variant === "expanded" ? (
            <>
              <Skeleton width={140} height={10} borderRadius={4} delay={delay} />
              <Skeleton width={100} height={10} borderRadius={4} delay={delay} />
            </>
          ) : null}
        </View>
        <Skeleton width={10} height={16} borderRadius={4} delay={delay} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  middle: { flex: 1, gap: 6 },
});
