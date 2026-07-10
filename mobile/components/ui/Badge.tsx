import { Text, View } from "react-native";
import { colors } from "../../constants/colors";

export type BadgeVariant = "default" | "success" | "warning" | "danger" | "info";

export interface BadgeProps {
  label: string;
  variant?: BadgeVariant;
  size?: "sm" | "md";
}

// Washes come from the theme-dynamic `colors` tokens so the chips read
// correctly on both paper and deep-evergreen surfaces (solid -100 palette
// chips glow on dark backgrounds). NOTE: opacity modifiers like
// bg-warning/15 don't work on the var()-backed semantic classes — that's
// why these are style props, not classNames.
const CONTAINER_STYLE: Record<BadgeVariant, () => { backgroundColor: string }> = {
  default: () => ({ backgroundColor: colors.muted }),
  // Distinct tinted surface — previously washed onto `colors.muted`, making
  // it indistinguishable from default/info (2026-07-10 UI audit).
  success: () => ({ backgroundColor: colors.successSurface }),
  warning: () => ({ backgroundColor: colors.warningSurface }),
  danger: () => ({ backgroundColor: colors.dangerSurface }),
  info: () => ({ backgroundColor: colors.muted }),
};

const LABEL: Record<BadgeVariant, string> = {
  default: "text-muted-foreground",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-primary",
};

export function Badge({ label, variant = "default", size = "sm" }: BadgeProps) {
  return (
    <View
      className={`self-start rounded-full ${size === "sm" ? "px-2 py-0.5" : "px-3 py-1"}`}
      style={CONTAINER_STYLE[variant]()}
    >
      <Text className={`font-sans font-medium ${LABEL[variant]} ${size === "sm" ? "text-xs" : "text-sm"}`}>
        {label}
      </Text>
    </View>
  );
}
