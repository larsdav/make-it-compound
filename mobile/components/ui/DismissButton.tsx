import { Pressable, Text, type StyleProp, type ViewStyle } from "react-native";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface DismissButtonProps {
  onPress: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Card-corner ✕ dismiss control. Negative margins pull the small glyph flush
 * into the corner while `minHeight`/`minWidth` still guarantee a full 44pt
 * hit area — done once here (a prior hand-rolled copy set `minWidth: 32`,
 * under target; don't repeat that).
 */
export function DismissButton({ onPress, accessibilityLabel = "Dismiss", style }: DismissButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="items-center justify-center active:opacity-70"
      style={[
        { minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, marginTop: -8, marginRight: -8 },
        style,
      ]}
    >
      <Text className="font-sans text-lg text-muted-foreground">✕</Text>
    </Pressable>
  );
}
