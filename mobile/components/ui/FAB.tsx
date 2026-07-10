import { Pressable, Text, type StyleProp, type ViewStyle } from "react-native";
import { colors } from "../../constants/colors";

export interface FABProps {
  /** Emoji or short glyph rendered in the circle (e.g. "+"). */
  icon: string;
  onPress: () => void;
  accessibilityLabel: string;
  style?: StyleProp<ViewStyle>;
}

const SIZE = 56;

/** 56×56 circular floating action button, bottom-right of a tab-root screen. */
export function FAB({ icon, onPress, accessibilityLabel, style }: FABProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="absolute bottom-5 right-5 items-center justify-center rounded-full active:opacity-90"
      style={[
        {
          width: SIZE,
          height: SIZE,
          backgroundColor: colors.primary,
          shadowColor: colors.shadow,
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.2,
          shadowRadius: 6,
          elevation: 5,
        },
        style,
      ]}
    >
      <Text className="font-sans text-2xl text-white">{icon}</Text>
    </Pressable>
  );
}
