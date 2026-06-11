import { ActivityIndicator, Pressable, Text, type StyleProp, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  disabled?: boolean;
  onPress: () => void;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

const CONTAINER: Record<ButtonVariant, string> = {
  primary: "bg-primary",
  secondary: "bg-muted border border-primary",
  ghost: "bg-transparent",
  danger: "bg-danger",
};

const LABEL: Record<ButtonVariant, string> = {
  primary: "text-white",
  secondary: "text-primary",
  ghost: "text-primary",
  danger: "text-white",
};

const SIZE: Record<ButtonSize, string> = {
  sm: "px-3",
  md: "px-4",
  lg: "px-6",
};

const LABEL_SIZE: Record<ButtonSize, string> = {
  sm: "text-sm",
  md: "text-base",
  lg: "text-lg",
};

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled = false,
  onPress,
  children,
  style,
  accessibilityLabel,
}: ButtonProps) {
  const blocked = disabled || loading;

  const handlePress = () => {
    if (blocked) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onPress();
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: blocked, busy: loading }}
      disabled={blocked}
      onPress={handlePress}
      className={`flex-row items-center justify-center rounded-xl ${CONTAINER[variant]} ${SIZE[size]} ${disabled ? "opacity-50" : "active:opacity-80"}`}
      style={[{ minHeight: MIN_TOUCH_TARGET }, style]}
    >
      {loading ? (
        <ActivityIndicator color={variant === "secondary" || variant === "ghost" ? colors.primary : colors.onPrimary} />
      ) : (
        <Text className={`font-sans font-semibold ${LABEL[variant]} ${LABEL_SIZE[size]}`}>
          {children}
        </Text>
      )}
    </Pressable>
  );
}
