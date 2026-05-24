/**
 * Slide-in banner that surfaces when the device loses connectivity.
 * Mounted globally in the root layout; sits above the tab bar.
 *
 * Uses expo-network instead of @react-native-community/netinfo to keep
 * the dep tree small — we only need a boolean "is reachable" signal,
 * not the rich connection-type info NetInfo provides.
 */

import { useEffect, useState } from "react";
import { Animated, AppState, StyleSheet, Text } from "react-native";
import * as Network from "expo-network";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";

const POLL_MS = 5_000;

export function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  // Lazy init — `new Animated.Value(...)` must only run once. useRef + .current
  // at render is a stale-closure footgun (and is now a React lint error);
  // useState's lazy initializer is the idiomatic replacement.
  const [translateY] = useState(() => new Animated.Value(-64));

  useEffect(() => {
    let cancelled = false;

    async function check() {
      try {
        const state = await Network.getNetworkStateAsync();
        if (cancelled) return;
        const reachable = !!state.isInternetReachable && state.isConnected !== false;
        setOffline(!reachable);
      } catch {
        // expo-network can throw on Android emulators — assume online.
        setOffline(false);
      }
    }

    void check();
    const interval = setInterval(check, POLL_MS);
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") void check(); });

    return () => {
      cancelled = true;
      clearInterval(interval);
      sub.remove();
    };
  }, []);

  useEffect(() => {
    Animated.timing(translateY, {
      toValue: offline ? 0 : -64,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [offline, translateY]);

  return (
    <Animated.View
      style={[styles.banner, { transform: [{ translateY }] }]}
      pointerEvents={offline ? "auto" : "none"}
      accessibilityLiveRegion="polite"
      accessibilityLabel="You're offline. Some data may be out of date."
      testID="offline-banner"
    >
      <Text style={styles.text}>You&apos;re offline. Showing cached data.</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: "absolute", top: 0, left: 0, right: 0,
    backgroundColor: colors.state.warn,
    paddingTop: 44, paddingBottom: 10, paddingHorizontal: 16,
    zIndex: 200, alignItems: "center",
  },
  text: { ...typography.bodyEmphasised, color: colors.text.primary },
});
