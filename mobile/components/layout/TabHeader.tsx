import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface TabHeaderProps {
  /** Left-aligned screen title. Omit for a centerSlot-only header (e.g. a
   *  bare month stepper with no title, as on the budget tab). */
  title?: string;
  /** Centered content, e.g. a month stepper (prev/label/next). Opaque to
   *  this component — build the stepper's own arrows into the node. */
  centerSlot?: ReactNode;
  /** Right-aligned icon button cluster. */
  right?: ReactNode;
}

/**
 * Tab-root header: left title + optional center slot + optional right icon
 * buttons. Typography matches `Header` (the back-chevron stack header) so
 * tab roots and pushed screens read as one system.
 */
export function TabHeader({ title, centerSlot, right }: TabHeaderProps) {
  return (
    <View className="w-full flex-row items-center justify-between px-4 py-2">
      {title ? (
        <Text className="flex-1 font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
          {title}
        </Text>
      ) : null}
      {centerSlot ? (
        <View className={title || right ? "flex-row items-center justify-center" : "flex-1 flex-row items-center justify-center"}>
          {centerSlot}
        </View>
      ) : null}
      {right ? (
        <View className="flex-row items-center justify-end" style={{ minHeight: MIN_TOUCH_TARGET }}>
          {right}
        </View>
      ) : null}
    </View>
  );
}
