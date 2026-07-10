import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface SegmentedControlOption<T extends string = string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string = string> {
  options: ReadonlyArray<SegmentedControlOption<T>>;
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Equal-width joined cells, single-select (e.g. session type, System/Light/
 * Dark). For a standalone rounded pill instead, use `Chip`.
 */
export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  style,
}: SegmentedControlProps<T>) {
  return (
    <View
      accessibilityLabel={accessibilityLabel}
      className="flex-row overflow-hidden rounded-xl border border-border"
      style={style}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => {
              void Haptics.selectionAsync();
              onChange(opt.value);
            }}
            className="flex-1 items-center justify-center px-1"
            style={{
              minHeight: MIN_TOUCH_TARGET,
              backgroundColor: selected ? colors.primary : colors.surface,
            }}
          >
            <Text
              className="text-center font-sans text-xs font-medium"
              style={{ color: selected ? colors.onPrimary : colors.foreground }}
              numberOfLines={1}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
