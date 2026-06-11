import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Card } from "../ui/Card";
import { Skeleton } from "../ui/Skeleton";

/**
 * Mirrors a quick-stat card (dashboard 2×2 grid / coach stats strip):
 * small label over a medium amount. Pass `style={{ flex: 1 }}` in grid rows
 * exactly like the real Card usage.
 */
export function StatCardSkeleton({
  style,
  delay,
}: {
  style?: StyleProp<ViewStyle>;
  delay?: number;
}) {
  return (
    <Card style={style}>
      <Skeleton width="60%" height={12} borderRadius={4} delay={delay} />
      <View style={styles.value}>
        <Skeleton width="80%" height={18} borderRadius={4} delay={delay} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  value: { marginTop: 8 },
});
