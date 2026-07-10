import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StackActions } from "@react-navigation/native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps } from "react";
import * as Haptics from "expo-haptics";
import { trackEvent } from "../../lib/analytics";
import { useColors } from "../../contexts/ThemeContext";
import { CONTENT_MAX_WIDTH } from "../../constants/layout";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export type TabBarVariant = "consumer" | "coach";

type IoniconName = ComponentProps<typeof Ionicons>["name"];

interface TabConfig {
  /** Filled glyph, shown when the tab is focused. */
  icon: IoniconName;
  /** Outline glyph, shown when the tab is not focused. */
  outlineIcon: IoniconName;
  label: string;
}

/** route name → icon pair + label (@expo/vector-icons Ionicons). */
const CONSUMER_TABS: Record<string, TabConfig> = {
  index: { icon: "home", outlineIcon: "home-outline", label: "Home" },
  budget: { icon: "wallet", outlineIcon: "wallet-outline", label: "Budget" },
  transactions: { icon: "receipt", outlineIcon: "receipt-outline", label: "Transactions" },
  accounts: { icon: "business", outlineIcon: "business-outline", label: "Accounts" },
  coach: { icon: "people", outlineIcon: "people-outline", label: "Coach" },
};

const COACH_TABS: Record<string, TabConfig> = {
  index: { icon: "stats-chart", outlineIcon: "stats-chart-outline", label: "Dashboard" },
  clients: { icon: "people", outlineIcon: "people-outline", label: "Clients" },
  settings: { icon: "settings", outlineIcon: "settings-outline", label: "Settings" },
};

export function TabBar({ state, navigation, variant }: BottomTabBarProps & { variant: TabBarVariant }) {
  const insets = useSafeAreaInsets();
  // TabBar renders outside <Screen> (the navigator owns it), so it can't rely
  // on Screen's theme-remount — consume the theme directly to flip live.
  const colors = useColors();
  const tabs = variant === "consumer" ? CONSUMER_TABS : COACH_TABS;

  // Hide the bar when the focused tab has navigated into a nested screen
  // (e.g. transactions/[id]) — detail screens get the full viewport.
  const focusedRoute = state.routes[state.index];
  const nestedIndex = focusedRoute?.state?.index;
  if (typeof nestedIndex === "number" && nestedIndex > 0) return null;

  return (
    // The outer bar spans the full screen (border/background edge-to-edge);
    // on wide screens only the tab ROW is capped and centered so tabs don't
    // stretch absurdly far apart.
    <View
      className="border-t border-border bg-surface"
      style={{ paddingBottom: insets.bottom }}
    >
      <View className="w-full flex-row self-center" style={{ maxWidth: CONTENT_MAX_WIDTH }}>
        {state.routes.map((route, index) => {
          const config = tabs[route.name];
          if (!config) return null; // hidden/nested routes don't get a tab
          const focused = state.index === index;

          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={config.label}
              className="flex-1 items-center justify-center py-2"
              style={{ minHeight: MIN_TOUCH_TARGET + 6 }}
              onPress={() => {
                void Haptics.selectionAsync();
                const event = navigation.emit({
                  type: "tabPress",
                  target: route.key,
                  canPreventDefault: true,
                });
                if (!focused && !event.defaultPrevented) {
                  trackEvent("dashboard_tab_switched", {
                    from_tab: state.routes[state.index]?.name ?? "unknown",
                    to_tab: route.name,
                  });
                  // If the target tab's nested stack has been left on a detail
                  // screen (e.g. a transaction opened from the dashboard), reset
                  // it to its root BEFORE focusing the tab — so switching to
                  // Transactions always lands on the list, never a stranded
                  // detail. (2026-06-22)
                  const nested = route.state as
                    | { key?: string; index?: number }
                    | undefined;
                  if (nested?.key && typeof nested.index === "number" && nested.index > 0) {
                    navigation.dispatch({ ...StackActions.popToTop(), target: nested.key });
                  }
                  navigation.navigate(route.name);
                }
              }}
            >
              <Ionicons
                name={focused ? config.icon : config.outlineIcon}
                size={22}
                color={focused ? colors.primary : colors.mutedForeground}
              />
              <Text
                className="font-sans text-[10px]"
                style={{
                  color: focused ? colors.primary : colors.mutedForeground,
                  fontWeight: focused ? "600" : "400",
                }}
              >
                {config.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
