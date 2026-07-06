import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StackActions } from "@react-navigation/native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import * as Haptics from "expo-haptics";
import { trackEvent } from "../../lib/analytics";
import { useColors } from "../../contexts/ThemeContext";
import { CONTENT_MAX_WIDTH } from "../../constants/layout";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

export type TabBarVariant = "consumer" | "coach";

interface TabConfig {
  icon: string;
  label: string;
}

/** route name → glyph + label. Emoji glyphs for Session 1; Session 2 swaps
 *  in the icon set without touching the layout. */
const CONSUMER_TABS: Record<string, TabConfig> = {
  index: { icon: "🏠", label: "Home" },
  budget: { icon: "💰", label: "Budget" },
  transactions: { icon: "🧾", label: "Transactions" },
  accounts: { icon: "🏦", label: "Accounts" },
  coach: { icon: "🤝", label: "Coach" },
};

const COACH_TABS: Record<string, TabConfig> = {
  index: { icon: "📊", label: "Dashboard" },
  clients: { icon: "👥", label: "Clients" },
  settings: { icon: "⚙️", label: "Settings" },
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
              <Text className="text-lg" style={{ opacity: focused ? 1 : 0.45 }}>
                {config.icon}
              </Text>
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
