/**
 * Root layout. Wraps the app in:
 *   - GestureHandlerRootView (REQUIRED at the outermost layer for RN
 *     Gesture Handler v2 — without it, gestures fail silently on Android)
 *   - SafeAreaProvider
 *   - PersistQueryClientProvider (React Query with AsyncStorage cache)
 *   - AuthProvider (Supabase session)
 *   - RealtimeProvider (NotificationHub WebSocket)
 *   - ToastHost (global toast)
 *
 * Plus Sentry init + RouteGuard that bounces between (auth) and (app)
 * based on auth status. The default export is wrapped with Sentry's
 * boundary so unhandled JS exceptions are captured with navigation
 * breadcrumbs.
 */

import { Stack, useRouter, useSegments, useRootNavigationState } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { AuthProvider, useAuth } from "@/auth/AuthContext";
import { AppLockProvider } from "@/auth/AppLockProvider";
import { RealtimeProvider } from "@/realtime/RealtimeProvider";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ToastHost } from "@/components/Toast";
import { queryClient, persister } from "@/api/queryClient";
import { initSentry, wrapWithSentry } from "@/observability/sentry";
import { colors } from "@/theme/colors";

initSentry();
SplashScreen.preventAutoHideAsync().catch(() => {});

function RouteGuard() {
  const { status } = useAuth();
  const segments   = useSegments();
  const router     = useRouter();
  // The root navigator isn't mounted on the very first render. Redirecting
  // before it is ready throws "Attempted to navigate before mounting the Root
  // Layout". This surfaces when the session resolves synchronously (restored
  // from storage) so `status` is "signed-in" on the first commit. Gate the
  // redirect on navigation being ready.
  const navState   = useRootNavigationState();

  useEffect(() => {
    if (!navState?.key) return;
    if (status === "loading") return;
    SplashScreen.hideAsync().catch(() => {});
    const inAuth = segments[0] === "(auth)";
    if (status === "signed-out" && !inAuth) {
      router.replace("/(auth)/sign-in");
    } else if (status === "signed-in" && inAuth) {
      router.replace("/(app)");
    }
  }, [status, segments, router, navState?.key]);

  if (status === "loading") {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={colors.brand.green} />
      </View>
    );
  }
  return null;
}

function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <PersistQueryClientProvider
          client={queryClient}
          persistOptions={{
            persister,
            // 24h max staleness — anything older is treated as fresh fetch.
            maxAge: 24 * 60 * 60_000,
          }}
        >
          <AuthProvider>
            <ErrorBoundary>
              <AppLockProvider>
                <RealtimeProvider>
                  <RouteGuard />
                  <Stack screenOptions={{ headerShown: false }} />
                  <OfflineBanner />
                  <ToastHost />
                  {/* "auto" follows the system color scheme — light mode gets dark text, dark mode gets light. */}
                  <StatusBar style="auto" />
                </RealtimeProvider>
              </AppLockProvider>
            </ErrorBoundary>
          </AuthProvider>
        </PersistQueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

// Wrap with Sentry so unhandled errors are captured + navigation
// breadcrumbs are auto-recorded (see src/observability/sentry.ts).
export default wrapWithSentry(RootLayout);

const styles = StyleSheet.create({
  loadingScreen: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: colors.surface.background,
    justifyContent: "center", alignItems: "center",
    zIndex: 100,
  },
});
