import "../global.css";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { Stack, router } from "expo-router";
import * as NavigationBar from "expo-navigation-bar";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { presentForegroundPush, pushNotificationType, routeForPushData } from "../lib/push";
import { trackEvent } from "../lib/analytics";
import { QueryClientProvider } from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { initSentry } from "../lib/sentry";
import { queryClient } from "../lib/queryClient";
import { useAuthStore } from "../stores/auth";
import { ThemeProvider, useTheme } from "../contexts/ThemeContext";
import { ToastProvider } from "../components/ui/Toast";
import { OfflineBanner } from "../components/ui/OfflineBanner";
import { UpdateGate } from "../components/UpdateGate";
import { AppLock } from "../components/AppLock";

initSentry();

// Hold the splash screen until the persisted session is restored, so the
// auth gate never flashes the welcome screen at a signed-in user.
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const initialize = useAuthStore((s) => s.initialize);
  const isInitialized = useAuthStore((s) => s.isInitialized);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (isInitialized) void SplashScreen.hideAsync();
  }, [isInitialized]);

  // Route notification taps to the matching screen (the server puts the web
  // actionUrl in data.url; routeForPushData maps it onto the mobile router).
  useEffect(() => {
    const handleTap = (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data;
      const target = routeForPushData(data);
      trackEvent("push_notification_tapped", {
        notification_type: pushNotificationType(data),
        screen_navigated_to: target ?? "none",
      });
      if (target) router.push(target as Parameters<typeof router.push>[0]);
    };
    const sub = Notifications.addNotificationResponseReceivedListener(handleTap);
    // A tap that COLD-started the app is delivered here, not to the listener.
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (response) handleTap(response);
    });
    // Foreground receipt (OS handlers don't run JS for background receipts —
    // those are only countable when tapped).
    const receivedSub = Notifications.addNotificationReceivedListener((notification) => {
      trackEvent("push_notification_received", {
        notification_type: pushNotificationType(notification.request.content.data),
      });
      // Android drops foreground notification-block pushes (expo/expo#11068);
      // re-present them manually so the heads-up banner shows while the app is
      // open. No-op on iOS and for our own re-presented copy.
      void presentForegroundPush(notification);
    });
    return () => {
      sub.remove();
      receivedSub.remove();
    };
  }, []);

  // App-lifecycle analytics: one `app_opened` per cold start, and an
  // `app_foregrounded` each time the app returns from the background (with
  // how long it was away). Fire-and-forget; 401s pre-sign-in are swallowed
  // by trackEvent.
  useEffect(() => {
    trackEvent("app_opened", { cold_start: "true" });
    let backgroundedAt: number | null = null;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        backgroundedAt = Date.now();
      } else if (state === "active" && backgroundedAt !== null) {
        const minutes = Math.round((Date.now() - backgroundedAt) / 60_000);
        backgroundedAt = null;
        trackEvent("app_foregrounded", { minutes_since_background: String(minutes) });
      }
    });
    return () => sub.remove();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <QueryClientProvider client={queryClient}>
            <ToastProvider>
              <ThemedStatusBar />
              {/* UpdateGate (kill switch / maintenance) wraps everything;
                  AppLock covers the signed-in session behind Face ID. */}
              <UpdateGate>
                <AppLock>
                  <Stack screenOptions={{ headerShown: false }} />
                  <OfflineBanner />
                </AppLock>
              </UpdateGate>
            </ToastProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/** System chrome follows the theme: status-bar icons flip (light icons on
 *  the dark ink surfaces, dark icons on paper), and on Android the system
 *  navigation-bar buttons flip too. Edge-to-edge (SDK 54 default) means the
 *  nav-bar background already shows the app surface — only the button style
 *  is themeable. */
function ThemedStatusBar() {
  const { resolved } = useTheme();

  useEffect(() => {
    if (Platform.OS === "android") {
      void NavigationBar.setButtonStyleAsync(resolved === "dark" ? "light" : "dark");
    }
  }, [resolved]);

  return <StatusBar style={resolved === "dark" ? "light" : "dark"} />;
}
