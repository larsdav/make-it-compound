import { View, type StyleProp, type ViewStyle } from "react-native";
import type { ReactNode } from "react";

/**
 * Accessibility root for every screen-level skeleton. Screen readers hear
 * "Loading" once; the shapes inside are hidden via the Skeleton primitive's
 * accessibilityElementsHidden/importantForAccessibility props.
 */
export function SkeletonScreen({
  label = "Loading",
  style,
  children,
}: {
  label?: string;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return (
    <View accessible accessibilityLabel={label} accessibilityRole="progressbar" style={style}>
      {children}
    </View>
  );
}
