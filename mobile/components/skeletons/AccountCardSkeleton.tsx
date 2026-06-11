import { StyleSheet, View } from "react-native";
import { Card } from "../ui/Card";
import { Skeleton } from "../ui/Skeleton";

/**
 * Mirrors AccountCard (components/ui/AccountCard.tsx): 40pt institution
 * glyph tile, name + type/mask sub-line, balance + sync-age column. ~80pt
 * tall including the my-1 margin.
 */
export function AccountCardSkeleton({ delay }: { delay?: number }) {
  return (
    <View style={styles.wrap}>
      <Card>
        <View style={styles.row}>
          <Skeleton width={40} height={40} borderRadius={12} delay={delay} />
          <View style={styles.middle}>
            <Skeleton width={140} height={16} borderRadius={4} delay={delay} />
            <Skeleton width={100} height={12} borderRadius={4} delay={delay} />
          </View>
          <View style={styles.right}>
            <Skeleton width={80} height={16} borderRadius={4} delay={delay} />
            <Skeleton width={56} height={10} borderRadius={4} delay={delay} />
          </View>
        </View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginVertical: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  middle: { flex: 1, gap: 6 },
  right: { alignItems: "flex-end", gap: 6 },
});
