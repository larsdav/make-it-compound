/**
 * Root layout. Wraps the entire app in:
 *   - SafeAreaProvider for notch/dynamic-island handling
 *   - AuthProvider so any screen can call useAuth()
 *   - A status-aware redirector that bounces between (auth) and (app)
 *     based on session presence
 *
 * Splash-screen handling: hide once auth resolves so we never flash an
 * empty screen during the initial getSession() round-trip.
 */

import { Stack, useRouter, useSegments } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { AuthProvider, useAuth } from "@/auth/AuthContext";
import { colors } from "@/theme/colors";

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
      <AuthProvider>
        <RouteGuard />
        <Stack screenOptions={{ headerShown: false }} />
        <StatusBar style="dark" />
      </AuthProvider>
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
