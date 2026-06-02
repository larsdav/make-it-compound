import { StyleSheet, View } from "react-native";
import { colors } from "@/theme/colors";

interface Props {
  /** 0..1 — clamped. */
  value: number;
  /** Custom fill color (defaults to brand green). Red when overspent. */
  color?: string;
  height?: number;
  testID?: string;
}

export function ProgressBar({ value, color = colors.brand.green, height = 8, testID }: Props) {
  const pct = Math.max(0, Math.min(1, value));
  return (
    <View
      testID={testID}
      style={[styles.track, { height }]}
      accessibilityRole="progressbar"
      // accessibilityValue min/max/now are typed as native integers — on the
      // new architecture (Fabric) a fractional `now` throws "Loss of precision
      // during arithmetic conversion: (long) 0.57". Express progress as an
      // integer percentage instead of a 0..1 fraction.
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}
    >
      <View style={[styles.fill, { width: `${pct * 100}%`, backgroundColor: color, height }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { backgroundColor: colors.surface.divider, borderRadius: 999, overflow: "hidden" },
  fill:  { borderRadius: 999 },
});
