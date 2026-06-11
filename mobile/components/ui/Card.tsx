import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import type { ReactNode } from "react";
import { colors } from "../../constants/colors";

export interface CardProps {
  children: ReactNode;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

const SHADOW: ViewStyle = {
  // iOS shadow + Android elevation.
  shadowColor: colors.shadow,
  shadowOffset: { width: 0, height: 1 },
  shadowOpacity: 0.08,
  shadowRadius: 4,
  elevation: 2,
};

export function Card({ children, onPress, style }: CardProps) {
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        android_ripple={{ color: colors.ripple }}
        className="rounded-2xl bg-surface p-4 active:opacity-90"
        style={[SHADOW, style]}
      >
        {children}
      </Pressable>
    );
  }
  return (
    <View className="rounded-2xl bg-surface p-4" style={[SHADOW, style]}>
      {children}
    </View>
  );
}
