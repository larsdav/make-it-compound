import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";
import { DismissButton } from "./DismissButton";

export type InlineAlertVariant = "warning" | "info" | "success" | "danger";

export interface InlineAlertProps {
  variant?: InlineAlertVariant;
  message: string;
  /** Emoji glyph prefixed before the message (e.g. "⚠️"). */
  icon?: string;
  /** Text-link action rendered on its own row below the message. Pass
   *  `disabled` while the action's mutation is in flight — the link dims and
   *  stops accepting presses, so a slow round trip can't double-submit. */
  action?: { label: string; onPress: () => void; disabled?: boolean };
  /** Renders an inline ✕ next to the message (compact/pill usage). */
  onDismiss?: () => void;
  /** Rounded pill shape for a horizontally-scrolling insight chip, instead
   *  of the default full-width block banner. */
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}

// Info has no dedicated surface token yet, so it washes onto `colors.muted`.
function surfaceFor(variant: InlineAlertVariant) {
  if (variant === "warning") return colors.warningSurface;
  if (variant === "danger") return colors.dangerSurface;
  if (variant === "success") return colors.successSurface;
  return colors.muted;
}

function textColorFor(variant: InlineAlertVariant) {
  if (variant === "warning") return colors.warning;
  if (variant === "danger") return colors.danger;
  if (variant === "success") return colors.success;
  return colors.foreground;
}

/** Inline warning/info/success/danger callout — tinted surface, small text. */
export function InlineAlert({
  variant = "info",
  message,
  icon,
  action,
  onDismiss,
  compact = false,
  style,
}: InlineAlertProps) {
  const textColor = textColorFor(variant);

  return (
    <View
      className={compact ? "rounded-2xl px-4 py-3" : "rounded-xl px-3 py-2"}
      style={[{ backgroundColor: surfaceFor(variant) }, style]}
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className="flex-1 font-sans text-xs" style={{ color: textColor }}>
          {icon ? `${icon} ` : ""}
          {message}
        </Text>
        {onDismiss ? (
          <DismissButton
            onPress={onDismiss}
            accessibilityLabel="Dismiss insight"
            style={{ marginTop: 0, marginRight: 0 }}
          />
        ) : null}
      </View>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: action.disabled === true }}
          disabled={action.disabled}
          onPress={action.onPress}
          className="mt-1 self-start active:opacity-70"
          style={{
            minHeight: MIN_TOUCH_TARGET,
            justifyContent: "center",
            opacity: action.disabled ? 0.5 : 1,
          }}
        >
          <Text className="font-sans text-xs font-semibold text-primary">{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
