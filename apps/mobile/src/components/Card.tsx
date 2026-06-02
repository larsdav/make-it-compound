import { StyleSheet, View, type ViewProps } from "react-native";
import { colors } from "@/theme/colors";
import { radius, shadows } from "@/theme/tokens";

interface CardProps extends ViewProps {
  /**
   * Visual treatment:
   *  - "default": white surface, hairline border, soft shadow-sm
   *  - "tint":    brand-green-light hero surface (stat strips, callouts)
   *  - "flat":    no shadow (use inside an already-elevated container)
   */
  variant?: "default" | "tint" | "flat";
  /** Convenience padding — omit and pad children yourself for list cards. */
  padded?: boolean;
}

/**
 * White surface with subtle border + lift. Use as the container for grouped
 * rows.
 *
 * Note: no `overflow: hidden` — on iOS that clips the drop shadow. Corners are
 * rounded via borderRadius, which is enough for our content (rows soften their
 * own press state so it doesn't visibly square off the corners).
 */
export function Card({ style, children, variant = "default", padded, ...rest }: CardProps) {
  return (
    <View
      {...rest}
      style={[
        styles.card,
        variant === "tint" && styles.tint,
        variant !== "flat" && shadows.sm,
        padded && styles.padded,
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface.card,
    borderRadius:    radius.lg,
    borderWidth:     1,
    borderColor:     colors.surface.border,
  },
  tint: {
    backgroundColor: colors.brand.greenLight,
    borderColor:     colors.brand.greenBorder,
  },
  padded: { padding: 16 },
});
