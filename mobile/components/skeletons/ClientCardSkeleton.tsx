import { StyleSheet, View } from "react-native";
import { Card } from "../ui/Card";
import { Skeleton, SkeletonAvatar } from "../ui/Skeleton";

/**
 * Mirrors ClientCard (components/ui/ClientCard.tsx): 44pt initials avatar,
 * health dot + name line, last-session sub-line, chevron. ~72pt tall plus
 * the 10pt list margin the real card carries.
 */
export function ClientCardSkeleton({ delay }: { delay?: number }) {
  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <SkeletonAvatar size={44} delay={delay} />
        <View style={styles.middle}>
          <Skeleton width={160} height={16} borderRadius={4} delay={delay} />
          <Skeleton width={120} height={12} borderRadius={4} delay={delay} />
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
