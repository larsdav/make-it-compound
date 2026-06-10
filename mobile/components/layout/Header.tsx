import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export interface HeaderProps {
  title: string;
  /** Show the back chevron (default true when navigation can go back). */
  showBack?: boolean;
  right?: ReactNode;
}

export function Header({ title, showBack = true, right }: HeaderProps) {
  const router = useRouter();
  const canGoBack = router.canGoBack();

  return (
    <View className="w-full flex-row items-center justify-between px-2 py-1">
      <View style={{ minWidth: MIN_TOUCH_TARGET }}>
        {showBack && canGoBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => router.back()}
            className="items-center justify-center"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-2xl text-primary">‹</Text>
          </Pressable>
        ) : null}
      </View>
      <Text className="flex-1 text-center font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
        {title}
      </Text>
      <View className="items-end" style={{ minWidth: MIN_TOUCH_TARGET }}>
        {right ?? null}
      </View>
    </View>
  );
}
