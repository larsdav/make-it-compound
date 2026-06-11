import "../global.css";
import { useEffect } from "react";
import { Platform } from "react-native";
import { Stack, router } from "expo-router";
import * as NavigationBar from "expo-navigation-bar";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { routeForPushData } from "../lib/push";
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
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const target = routeForPushData(response.notification.request.content.data);
      if (target) router.push(target as Parameters<typeof router.push>[0]);
    });
    // A tap that COLD-started the app is delivered here, not to the listener.
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (!response) return;
      const target = routeForPushData(response.notification.request.content.data);
      if (target) router.push(target as Parameters<typeof router.push>[0]);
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
