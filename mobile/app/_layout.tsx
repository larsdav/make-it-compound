import "../global.css";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState, Platform } from "react-native";
import { Stack, router } from "expo-router";
import Constants from "expo-constants";
import * as NavigationBar from "expo-navigation-bar";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { performPushTap, presentForegroundPush, pushNotificationType } from "../lib/push";
import { trackEvent } from "../lib/analytics";
import { recordAppSession } from "../lib/store-review";
import { QueryClientProvider } from "@tanstack/react-query";
import { PersistQueryClientProvider, type Persister } from "@tanstack/react-query-persist-client";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as Sentry from "@sentry/react-native";
import { initSentry } from "../lib/sentry";
import { queryClient } from "../lib/queryClient";
import { initQueryPersister } from "../lib/queryPersist";
import { useAuthStore } from "../stores/auth";
import { useAdaptiveOrientation } from "../hooks/useAdaptiveOrientation";
import { ThemeProvider, useTheme } from "../contexts/ThemeContext";
import { ToastProvider } from "../components/ui/Toast";
import { OfflineBanner } from "../components/ui/OfflineBanner";
import { UpdateGate } from "../components/UpdateGate";
import { AppLock } from "../components/AppLock";

initSentry();

/**
 * Cold-start notification tap — a tap that launched the app from a killed
 * state is delivered via getLastNotificationResponseAsync(), which runs
 * before the (app) navigator tree is mounted. Navigating immediately would
 * race against the auth/gate checks in (app)/_layout.tsx.
 *
 * Instead, we park the response here. (app)/_layout.tsx reads and clears it
 * once it has confirmed the authenticated state, then calls performPushTap.
 */
export const pendingColdStartTap = {
  current: null as Notifications.NotificationResponse | null,
};

const APP_VERSION = Constants.expoConfig?.version ?? "1.0.0";
// 24h on disk — older blobs are discarded on restore. Matches the queryClient
// gcTime so a hydrated query isn't immediately collected.
const PERSIST_MAX_AGE = 24 * 60 * 60 * 1000;
// `boot` establishes the session/gate — always re-fetched fresh, never served
// stale from disk.
const PERSIST_DEHYDRATE = {
  shouldDehydrateQuery: (query: { state: { status: string }; queryKey: readonly unknown[] }) =>
    query.state.status === "success" && query.queryKey[0] !== "boot",
};

// Hold the splash screen until the persisted session is restored, so the
// auth gate never flashes the welcome screen at a signed-in user.
void SplashScreen.preventAutoHideAsync();

function RootLayout() {
  const initialize = useAuthStore((s) => s.initialize);
  const isInitialized = useAuthStore((s) => s.isInitialized);
  // undefined = persister still bootstrapping; null = bootstrap failed
  // (memory-only mode); Persister = ready.
  const [persister, setPersister] = useState<Persister | null | undefined>(undefined);

  // Portrait on phones, free rotation on ≥600dp screens (Android only —
  // iOS keeps the static app.json portrait lock).
  useAdaptiveOrientation();

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    void initQueryPersister().then(setPersister);
  }, []);

  useEffect(() => {
    // Hold the splash until BOTH the session and the persister have resolved,
    // so the first frame already has its restored cache (no skeleton flash).
    if (isInitialized && persister !== undefined) void SplashScreen.hideAsync();
  }, [isInitialized, persister]);

  // Route notification taps to the matching screen (the server puts the web
  // actionUrl in data.url; routeForPushData maps it onto the mobile router).
  useEffect(() => {
    const handleTap = (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data;
      const target = performPushTap(data, (href) =>
        router.navigate(href as Parameters<typeof router.navigate>[0]),
      );
      trackEvent("push_notification_tapped", {
        notification_type: pushNotificationType(data),
        screen_navigated_to: target ?? "none",
      });
    };
    const sub = Notifications.addNotificationResponseReceivedListener(handleTap);
    // A tap that COLD-started the app is delivered via getLastNotificationResponseAsync,
    // not the listener above. At this point in the mount lifecycle the (app) navigator
    // tree (auth/gate checks) hasn't completed yet, so navigating immediately would
    // race against it. We park the response and let (app)/_layout.tsx pick it up once
    // the authenticated state is confirmed.
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (response) pendingColdStartTap.current = response;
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
    // Count the session for the store-review gates (never prompts here —
    // launch is not a trigger; this only feeds the min-sessions gate).
    void recordAppSession();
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
          {/* Wait for the persister to resolve before mounting the query tree
              so the restored cache is in place on the first render (the native
              splash is still up — see the hideAsync gate above). */}
          {persister !== undefined ? (
            <QueryProviders persister={persister}>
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
            </QueryProviders>
          ) : null}
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Mounts the query client with on-disk persistence when available, falling
 * back to memory-only if the persister failed to bootstrap. The `buster`
 * embeds the signed-in user id so a different account's persisted cache is
 * discarded rather than restored, and the app version so a release that
 * changes wire shapes starts fresh.
 */
function QueryProviders({ persister, children }: { persister: Persister | null; children: ReactNode }) {
  const userId = useAuthStore((s) => s.session?.user.id) ?? "anon";
  const buster = `${userId}:${APP_VERSION}`;
  const persistOptions = useMemo(
    () => ({ persister: persister!, maxAge: PERSIST_MAX_AGE, buster, dehydrateOptions: PERSIST_DEHYDRATE }),
    [persister, buster],
  );

  if (!persister) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      {children}
    </PersistQueryClientProvider>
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

// Wrap the root so Sentry installs its error boundary + navigation/touch
// instrumentation (initSentry() above sets the DSN/options; this captures the
// React tree). The DSN comes from EXPO_PUBLIC_SENTRY_DSN — set in the EAS
// "production" environment, inlined into the production bundle at build time.
export default Sentry.wrap(RootLayout);
