/**
 * Root layout. Wraps the app in:
 *   - SafeAreaProvider
 *   - QueryClientProvider (React Query)
 *   - AuthProvider (Supabase session)
 *   - RealtimeProvider (NotificationHub WebSocket)
 *   - ToastHost (global toast)
 *
 * Plus Sentry init + RouteGuard that bounces between (auth) and (app)
 * based on auth status.
 */

import { Stack, useRouter, useSegments } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/auth/AuthContext";
import { AppLockProvider } from "@/auth/AppLockProvider";
import { RealtimeProvider } from "@/realtime/RealtimeProvider";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { OfflineBanner } from "@/components/OfflineBanner";
import { ToastHost } from "@/components/Toast";
import { queryClient } from "@/api/queryClient";
import { initSentry } from "@/observability/sentry";
import { colors } from "@/theme/colors";

initSentry();
SplashScreen.preventAutoHideAsync().catch(() => {});

function RouteGuard() {
  const { status } = useAuth();
  const segments   = useSegments();
  const router     = useRouter();

  useEffect(() => {
    if (status === "loading") return;
    SplashScreen.hideAsync().catch(() => {});
    const inAuth = segments[0] === "(auth)";
    if (status === "signed-out" && !inAuth) {
      router.replace("/(auth)/sign-in");
    } else if (status === "signed-in" && inAuth) {
      router.replace("/(app)");
    }
  }, [status, segments, router]);

  if (status === "loading") {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={colors.brand.green} />
      </View>
    );
  }
  return null;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ErrorBoundary>
            <AppLockProvider>
              <RealtimeProvider>
                <RouteGuard />
                <Stack screenOptions={{ headerShown: false }} />
                <OfflineBanner />
                <ToastHost />
                <StatusBar style="dark" />
              </RealtimeProvider>
            </AppLockProvider>
          </ErrorBoundary>
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: colors.surface.background,
    justifyContent: "center", alignItems: "center",
    zIndex: 100,
  },
});
