import { Pressable, Text, type StyleProp, type ViewStyle } from "react-native";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface ChipProps {
  label: string;
  selected: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Standalone rounded-full pill, single-select (e.g. transaction/account
 * filters, meeting cadence). For equal-width joined cells instead, use
 * `SegmentedControl`.
 */
export function Chip({ label, selected, onPress, accessibilityLabel, style }: ChipProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      onPress={onPress}
      className="items-center justify-center rounded-full px-4"
      style={[
        {
          minHeight: MIN_TOUCH_TARGET,
          backgroundColor: selected ? colors.primary : colors.surface,
          borderWidth: 1,
          borderColor: selected ? colors.primary : colors.border,
        },
        style,
      ]}
    >
      <Text
        className="font-sans text-sm font-medium"
        style={{ color: selected ? colors.onPrimary : colors.foreground }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
